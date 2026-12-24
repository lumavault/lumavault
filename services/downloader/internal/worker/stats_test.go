package worker

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"testing/synctest"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
)

func TestMeterSpeedSpansTheWindow(t *testing.T) {
	var m meter
	t0 := time.Now()
	for s := range 30 {
		m.add(t0.Add(time.Duration(s)*time.Second), uint64(s)*1000)
	}
	if got := m.speed(); got != 1000 {
		t.Errorf("speed = %d, want 1000", got)
	}
	if n := len(m.samples); n != int(speedWindow/time.Second)+1 {
		t.Errorf("kept %d samples, want one per second of the window plus its start", n)
	}
	// Bursts even out across the window.
	var burst meter
	for s := range 11 {
		bytes := uint64(0)
		if s >= 5 {
			bytes = 10_000
		}
		burst.add(t0.Add(time.Duration(s)*time.Second), bytes)
	}
	if got := burst.speed(); got != 1000 {
		t.Errorf("speed after one burst = %d, want 1000", got)
	}
}

func TestJobStatsAverageAndTimeLeft(t *testing.T) {
	t0 := time.Now()
	m := meter{firstByte: t0}
	m.add(t0, 0)
	m.add(t0.Add(2*time.Second), 2000)
	s := jobStats(&m, t0.Add(2*time.Second), 2000, 10_000)
	if s.GetBytesPerSecond() != 1000 || s.GetAverageBytesPerSecond() != 1000 {
		t.Errorf("speeds = %d and %d, want 1000 and 1000", s.GetBytesPerSecond(), s.GetAverageBytesPerSecond())
	}
	if s.SecondsLeft == nil || s.GetSecondsLeft() != 8 {
		t.Errorf("seconds left = %v, want 8", s.SecondsLeft)
	}
	if s := jobStats(&m, t0.Add(2*time.Second), 2000, 0); s.SecondsLeft != nil {
		t.Errorf("seconds left with no known size = %d, want unset", s.GetSecondsLeft())
	}
	// A burst right after the first byte counts as a second, not a huge speed.
	if got := m.average(t0.Add(100*time.Millisecond), 5000); got != 5000 {
		t.Errorf("average just after the first byte = %d, want 5000", got)
	}
	if s := jobStats(&meter{}, t0, 0, 10_000); s.SecondsLeft != nil || s.GetBytesPerSecond() != 0 {
		t.Errorf("stats with no bytes = %v, want zero speed and no time left", s)
	}
}

func TestTimeLeftStaysSteadyThroughPieceBursts(t *testing.T) {
	const total = 10_000_000
	t0 := time.Now()
	var m meter
	var bytes uint64
	leftAt := func(s int) float64 {
		at := t0.Add(time.Duration(s) * time.Second)
		m.add(at, bytes)
		st := jobStats(&m, at, bytes, total)
		if st.SecondsLeft == nil {
			t.Fatalf("no time left at %d s", s)
		}
		return float64(st.GetSecondsLeft())
	}
	// A verified 8000 byte piece every 8 seconds is 1000 bytes a second on average, while the
	// 10 second window sees one or two pieces.
	m.add(t0, 0)
	for s := 1; s <= 120; s++ {
		if s%8 == 0 {
			bytes += 8000
		}
		if s <= 60 {
			m.add(t0.Add(time.Duration(s)*time.Second), bytes)
			continue
		}
		want := float64(total-bytes) / 1000
		if got := leftAt(s); got < want*0.85 || got > want*1.15 {
			t.Fatalf("time left at %d s = %.0f, want within 15%% of %.0f", s, got, want)
		}
	}
	// A lasting drop to 250 bytes a second shows within a few minutes.
	for s := 121; s <= 300; s++ {
		bytes += 250
		m.add(t0.Add(time.Duration(s)*time.Second), bytes)
	}
	want := float64(total-bytes) / 250
	if got := leftAt(301); got < want*0.9 || got > want*1.1 {
		t.Errorf("time left after the drop = %.0f, want within 10%% of %.0f", got, want)
	}
}

func TestConversionProgressGivesPercentAndShrinkingTimeLeft(t *testing.T) {
	const length = 100 * time.Second
	t0 := time.Now()
	var m meter
	lastLeft := uint32(math.MaxUint32)
	// The encode moves through the source at half real time, so 100 seconds of source take 200.
	for s := 0; s <= 160; s++ {
		done := time.Duration(s) * time.Second / 2
		m.add(t0.Add(time.Duration(s)*time.Second), uint64(done.Microseconds()))
		p := conversionProgress(&m, done, length)
		if want := uint32(done * 100 / length); p.GetPercent() != want {
			t.Fatalf("percent at %d s = %d, want %d", s, p.GetPercent(), want)
		}
		if s == 0 {
			if p.SecondsLeft != nil {
				t.Errorf("time left before any speed = %d, want unset", p.GetSecondsLeft())
			}
			continue
		}
		if p.GetSecondsLeft() > lastLeft {
			t.Fatalf("time left at %d s = %d, up from %d", s, p.GetSecondsLeft(), lastLeft)
		}
		lastLeft = p.GetSecondsLeft()
	}
	// 20 seconds of source are left at half speed.
	if lastLeft < 36 || lastLeft > 44 {
		t.Errorf("time left near the end = %d, want about 40", lastLeft)
	}
	if p := conversionProgress(&m, length+time.Second, length); p.GetPercent() != 100 || p.GetSecondsLeft() != 0 {
		t.Errorf("progress past the source's end = %v, want 100%% and no time left", p)
	}
}

func TestConversionProgressReportsEverySecondUntilItEnds(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client := &reportClient{start: time.Now()}
		w := New(client, nil, nil, copyConverter{}, nil, &fakeTunnel{}, Config{ProgressInterval: 15 * time.Second}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		l := newLease(&cinemav1.DownloadTask{JobId: "job-1", LeaseToken: "lease", LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute))})
		l.fetchEnded()
		l.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_CONVERTING)
		ctx, cancel := context.WithCancelCause(t.Context())
		defer cancel(nil)
		go w.keepLease(ctx, cancel, "job-1", l, w.log)

		time.Sleep(500 * time.Millisecond)
		for s := range 4 {
			l.converted(time.Duration(s+1)*10*time.Second, 100*time.Second)
			time.Sleep(time.Second)
		}
		synctest.Wait()
		got := client.take()
		assertTimes(t, "converting", got, 1*time.Second, 2*time.Second, 3*time.Second, 4*time.Second)
		for i, r := range got {
			if want := uint32(i+1) * 10; r.req.GetConversion().GetPercent() != want {
				t.Errorf("report %d percent = %d, want %d", i, r.req.GetConversion().GetPercent(), want)
			}
		}
		if last := got[len(got)-1].req.GetConversion(); last.SecondsLeft == nil {
			t.Errorf("last conversion progress = %v, want a time left", last)
		}

		l.converted(0, 0)
		time.Sleep(20 * time.Second)
		synctest.Wait()
		for _, r := range client.take() {
			if r.req.GetConversion() != nil {
				t.Errorf("report at %s carried conversion progress after it ended", r.at)
			}
		}
	})
}

// The API drops live progress it has not heard about for 5 seconds, and a chunk takes minutes.
func TestCopyProgressReportsEverySecondWhileNothingMoves(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client := &reportClient{start: time.Now()}
		w := New(client, nil, nil, copyConverter{}, nil, &fakeTunnel{}, Config{ProgressInterval: 15 * time.Second}, slog.New(slog.DiscardHandler))
		l := newLease(&cinemav1.DownloadTask{JobId: "job-1", LeaseToken: "lease", LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute))})
		l.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_COPYING)
		l.copied([]cinemav1.CopyKind{kind720}, convert.CopyStats{Done: time.Minute, Length: time.Hour})
		ctx, cancel := context.WithCancelCause(t.Context())
		defer cancel(nil)
		go w.keepLease(ctx, cancel, "job-1", l, w.log)

		time.Sleep(3500 * time.Millisecond)
		synctest.Wait()
		assertTimes(t, "copying", client.take(), 1*time.Second, 2*time.Second, 3*time.Second)
	})
}

func TestLiveStatsReportEverySecondUntilTheFetchEnds(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client := &reportClient{start: time.Now()}
		w := New(client, nil, nil, copyConverter{}, nil, &fakeTunnel{}, Config{ProgressInterval: 15 * time.Second}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		l := newLease(&cinemav1.DownloadTask{JobId: "job-1", LeaseToken: "lease", LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute)), SizeBytes: ptr(uint64(100_000))})
		ctx, cancel := context.WithCancelCause(t.Context())
		defer cancel(nil)
		go w.keepLease(ctx, cancel, "job-1", l, w.log)

		l.Progress(1000, 0)
		time.Sleep(500 * time.Millisecond)
		for i := range 4 {
			l.Progress(uint64(i+2)*1000, 0)
			time.Sleep(time.Second)
		}
		// Nothing changes for 3 seconds, yet live stats still go out every second.
		time.Sleep(3 * time.Second)
		synctest.Wait()
		got := client.take()
		assertTimes(t, "live", got, 1*time.Second, 2*time.Second, 3*time.Second, 4*time.Second, 5*time.Second, 6*time.Second, 7*time.Second)
		last := got[len(got)-1].req.GetStats()
		if last.GetBytesPerSecond() == 0 || last.GetAverageBytesPerSecond() == 0 || last.SecondsLeft == nil || last.GetSwarm() != nil {
			t.Errorf("last live stats = %v, want speeds, time left, and no swarm", last)
		}

		l.fetchEnded()
		time.Sleep(20 * time.Second)
		synctest.Wait()
		for _, r := range client.take() {
			if r.req.GetStats() != nil {
				t.Errorf("report at %s carried stats after the fetch ended", r.at)
			}
		}
	})
}

func TestRaceWinnerStartsStatsWithItsSwarm(t *testing.T) {
	l := newLease(&cinemav1.DownloadTask{Race: []*cinemav1.RaceCandidate{{}, {}}})
	if s := l.state(time.Now()); s.stats != nil {
		t.Fatalf("stats before the race has a winner = %v, want none", s.stats)
	}
	firstByte := time.Now().Add(-4 * time.Second)
	r := &racer{firstByte: firstByte}
	r.Swarm(func() *cinemav1.TorrentSwarm { return &cinemav1.TorrentSwarm{ConnectedSeeders: 3} })
	r.Progress(4000, 8000)
	r.win(l)
	s := l.state(time.Now())
	if s.stats.GetSwarm().GetConnectedSeeders() != 3 {
		t.Errorf("swarm after the win = %v, want the winner's", s.stats.GetSwarm())
	}
	if avg := s.stats.GetAverageBytesPerSecond(); avg < 900 || avg > 1000 {
		t.Errorf("average = %d, want about 1000 since the winner's first byte", avg)
	}
}

func TestJobWaitingForDiskShowsItThenMovesOn(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		disk, free := fullDisk(t)
		task := &cinemav1.DownloadTask{JobId: "job-1"}
		l := newLease(task)
		var afterSpace cinemav1.DownloadStep
		stopHere := errors.New("stop after the space is held")
		w := New(nil, nil, reserveThen(func(context.Context, fetch.Reporter) error {
			afterSpace = l.currentStep()
			return stopHere
		}), nil, nil, nil, Config{}, nil)
		w.disk = disk
		go func() {
			time.Sleep(time.Minute)
			if got := l.currentStep(); got != cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_DISK {
				t.Errorf("step while the disk is full = %v, want waiting for disk", got)
			}
			free()
		}()
		if _, err := w.attempt(t.Context(), task, filepath.Join(t.TempDir(), "job-1"), l, nil, discardLog); !errors.Is(err, stopHere) {
			t.Fatalf("err = %v, want the fetch to go on once space was free", err)
		}
		if afterSpace != cinemav1.DownloadStep_DOWNLOAD_STEP_CONNECTING {
			t.Errorf("step once space was held = %v, want connecting", afterSpace)
		}
	})
}

func TestSeededTorrentReportsSpeedSeedersAndRisingPieces(t *testing.T) {
	const pieceLen = 64 << 10
	seed := seedtest.Start(t, []seedtest.File{{Path: "movie.mkv", Data: make([]byte, 16*pieceLen)}},
		seedtest.Options{PieceLength: pieceLen, UploadBytesPerSecond: 256 << 10})
	api := newFakeAPI(torrentJob("job-1", seed, 0))
	h := start(t, api, torrentFetcher(t), 6)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	var fast, seeded bool
	piecesSeen := map[uint32]bool{}
	var lastPieces uint32
	for _, s := range api.stats["job-1"] {
		fast = fast || s.GetBytesPerSecond() > 0
		sw := s.GetSwarm()
		if sw == nil {
			t.Fatal("a torrent report carried no swarm")
		}
		seeded = seeded || sw.GetConnectedSeeders() >= 1
		if sw.GetPiecesDone() < lastPieces {
			t.Errorf("pieces went down from %d to %d", lastPieces, sw.GetPiecesDone())
		}
		lastPieces = sw.GetPiecesDone()
		piecesSeen[lastPieces] = true
		if sw.GetPiecesTotal() != 0 && sw.GetPiecesTotal() != 16 {
			t.Errorf("pieces total = %d, want 16", sw.GetPiecesTotal())
		}
	}
	if !fast || !seeded || len(piecesSeen) < 3 {
		t.Errorf("speed seen %v, seeder seen %v, %d piece counts seen; want speed, a seeder, and rising pieces", fast, seeded, len(piecesSeen))
	}
}

func TestSeasonPackJobsReportOnlyTheirOwnBytesAndPieces(t *testing.T) {
	const pieceLen = 64 << 10
	seed := seedtest.Start(t, []seedtest.File{
		{Path: "Show.S01E01.mkv", Data: make([]byte, 8*pieceLen)},
		{Path: "Show.S01E02.mkv", Data: make([]byte, 16*pieceLen)},
	}, seedtest.Options{Name: "Show S01", PieceLength: pieceLen, UploadBytesPerSecond: 512 << 10})
	api := newFakeAPI(torrentJob("job-1", seed, 0), torrentJob("job-2", seed, 1))
	// Reports go out on a timer, so a job this small could finish before its final total is sent.
	gateSaving(t, api)
	h := start(t, api, torrentFetcher(t), 6)
	h.waitDone(t, 2)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	for i, want := range []struct {
		bytes  uint64
		pieces uint32
	}{{8 * pieceLen, 8}, {16 * pieceLen, 16}} {
		job := "job-" + strconv.Itoa(i+1)
		shared := false
		for _, s := range api.stats[job] {
			shared = shared || s.GetSwarm().GetPeersShared()
			if total := s.GetSwarm().GetPiecesTotal(); total != 0 && total != want.pieces {
				t.Errorf("%s pieces total = %d, want %d", job, total, want.pieces)
			}
			if done := s.GetSwarm().GetPiecesDone(); done > want.pieces {
				t.Errorf("%s pieces done = %d, past its own %d", job, done, want.pieces)
			}
		}
		if got := api.downloaded[job]; got != want.bytes {
			t.Errorf("%s reported %d bytes, want its own %d", job, got, want.bytes)
		}
		if !shared {
			t.Errorf("%s never reported its peers as shared", job)
		}
	}
}

func TestHTTPSJobReportsSpeedAndTimeLeftWithoutSwarm(t *testing.T) {
	const chunk, chunks = 16 << 10, 20
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(chunk*chunks))
		buf := make([]byte, chunk)
		for range chunks {
			w.Write(buf)
			w.(http.Flusher).Flush()
			time.Sleep(50 * time.Millisecond)
		}
	}))
	defer srv.Close()
	guard, err := netguard.New([]string{"127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	fetcher := fetch.HTTPS{Client: guard.Client(srv.Client().Transport.(*http.Transport))}
	api := newFakeAPI(task("job-1", srv.URL+"/movie.mkv"))
	h := start(t, api, fetcher, 6)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	var fast, timed bool
	for _, s := range api.stats["job-1"] {
		fast = fast || s.GetBytesPerSecond() > 0
		timed = timed || s.SecondsLeft != nil
		if s.GetSwarm() != nil {
			t.Fatalf("an HTTPS report carried a swarm: %v", s.GetSwarm())
		}
	}
	if !fast || !timed {
		t.Errorf("speed seen %v, time left seen %v; want both", fast, timed)
	}
}

func ptr[T any](v T) *T { return &v }

func TestSavingProgressReportsEverySecondWithItsPhase(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client := &reportClient{start: time.Now()}
		w := New(client, nil, nil, copyConverter{}, nil, &fakeTunnel{}, Config{ProgressInterval: 15 * time.Second}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		l := newLease(&cinemav1.DownloadTask{JobId: "job-1", LeaseToken: "lease", LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute))})
		l.fetchEnded()
		l.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_SAVING)
		ctx, cancel := context.WithCancelCause(t.Context())
		defer cancel(nil)
		go w.keepLease(ctx, cancel, "job-1", l, w.log)

		l.savingPhase(cinemav1.SavingPhase_SAVING_PHASE_HASHING, 4000)
		time.Sleep(500 * time.Millisecond)
		for range 3 {
			l.saved(1000)
			time.Sleep(time.Second)
		}
		synctest.Wait()
		got := client.take()
		assertTimes(t, "hashing", got, 1*time.Second, 2*time.Second, 3*time.Second)
		last := got[len(got)-1].req.GetSaving()
		if last.GetPhase() != cinemav1.SavingPhase_SAVING_PHASE_HASHING || last.GetDoneBytes() != 3000 || last.GetTotalBytes() != 4000 || last.GetBytesPerSecond() == 0 || last.SecondsLeft == nil {
			t.Errorf("last hashing progress = %v, want 3000 of 4000 with a speed and time left", last)
		}

		// A file sent again after a wait for storage starts over from where it began.
		l.savingPhase(cinemav1.SavingPhase_SAVING_PHASE_UPLOADING, 4000)
		l.saved(2500)
		l.rewindSaved(1000)
		time.Sleep(time.Second)
		synctest.Wait()
		up := client.take()
		if p := up[len(up)-1].req.GetSaving(); p.GetPhase() != cinemav1.SavingPhase_SAVING_PHASE_UPLOADING || p.GetDoneBytes() != 1000 {
			t.Errorf("upload progress = %v, want 1000 bytes uploading", p)
		}
	})
}

func TestPlanFilesHashesEveryFileBeforeUploading(t *testing.T) {
	dir := t.TempDir()
	var paths []string
	for i, size := range []int{10, 20, 30} {
		p := filepath.Join(dir, strconv.Itoa(i))
		if err := os.WriteFile(p, make([]byte, size), 0o600); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, p)
	}
	l := newLease(&cinemav1.DownloadTask{JobId: "job-1"})
	plans, err := planFiles(paths, nil, l)
	if err != nil {
		t.Fatal(err)
	}
	if plans.total != 60 || len(plans.byPath) != 3 || l.savedBytes() != 60 {
		t.Errorf("planned %d files of %d bytes with %d hashed, want 3 of 60 all hashed", len(plans.byPath), plans.total, l.savedBytes())
	}
}
