package worker

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
)

var discardLog = slog.New(slog.DiscardHandler)

// raceTask is a Play now task racing one HTTPS link per candidate, indexed from 0.
func raceTask(jobID string, urls ...string) *cinemav1.DownloadTask {
	t := &cinemav1.DownloadTask{
		JobId:          jobID,
		LeaseToken:     "lease-" + jobID,
		LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute)),
		Target:         &cinemav1.SourceTarget{Target: &cinemav1.SourceTarget_TmdbMovieId{TmdbMovieId: 603}},
		Mode:           cinemav1.RequestMode_REQUEST_MODE_ASAP,
	}
	for i, url := range urls {
		t.Race = append(t.Race, &cinemav1.RaceCandidate{
			CandidateIndex: uint32(i),
			Location:       &cinemav1.DownloadLocation{Location: &cinemav1.DownloadLocation_HttpsUrl{HttpsUrl: url}},
		})
	}
	return t
}

// pacedFetcher writes each link's file in steps, sleeping between them: links named by
// a step duration fetch at that pace, and "dead" fetches nothing until cancelled.
type pacedFetcher struct {
	size  int
	steps int
}

func (p pacedFetcher) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	url := task.GetLocation().GetHttpsUrl()
	if err := space.Reserve(ctx, uint64(p.size)); err != nil {
		return "", err
	}
	if url == "dead" {
		<-ctx.Done()
		return "", context.Cause(ctx)
	}
	pace, err := time.ParseDuration(url)
	if err != nil {
		return "", err
	}
	dst := filepath.Join(dir, "movie.mp4")
	f, err := os.Create(dst)
	if err != nil {
		return "", err
	}
	defer f.Close()
	data := bytes.Repeat([]byte(url[:1]), p.size/p.steps)
	for i := range p.steps {
		if _, err := f.Write(data); err != nil {
			return "", err
		}
		report.Progress(uint64((i+1)*len(data)), uint64(p.size))
		select {
		case <-time.After(pace):
		case <-ctx.Done():
			return "", context.Cause(ctx)
		}
	}
	return dst, nil
}

func TestRaceKeepsFastestAndDeletesTheOthers(t *testing.T) {
	// 4 KiB per step: 20ms reaches about 20 steps in the window, 60ms about 7, then the
	// winner runs on past the window to finish its 40 steps.
	api := newFakeAPI(raceTask("job-1", "60ms", "20ms", "dead"))
	fetcher := pacedFetcher{size: 40 * 4096, steps: 40}
	dir := t.TempDir()
	var left []string
	api.onWinner = func(jobID string) {
		entries, _ := os.ReadDir(filepath.Join(dir, jobID))
		for _, e := range entries {
			left = append(left, e.Name())
		}
	}
	h := start(t, api, fetcher, 1, options{dir: dir, raceWindow: 400 * time.Millisecond})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.winners["job-1"]; !slices.Equal(got, []uint32{1}) {
		t.Errorf("reported winners %v, want candidate 1", got)
	}
	if want := []string{constants.RaceDirPrefix + "1"}; !slices.Equal(left, want) {
		t.Errorf("job folder held %v when the winner was reported, want only %v", left, want)
	}
	if len(api.failures) != 0 {
		t.Errorf("losers were failed: %v", api.failures)
	}
	_, stored, ok := h.gateway.Object(api.finished["job-1"])
	if !ok || !bytes.Equal(stored, bytes.Repeat([]byte("2"), 40*4096)) {
		t.Errorf("stored %d bytes, want the fastest candidate's file", len(stored))
	}
	h.assertTempEmpty(t)
}

func TestRaceKeepsACandidateThatFinishesFirst(t *testing.T) {
	api := newFakeAPI(raceTask("job-1", "dead", "1ms"))
	h := start(t, api, pacedFetcher{size: 4096, steps: 4}, 1, options{raceWindow: time.Hour})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.winners["job-1"]; !slices.Equal(got, []uint32{1}) {
		t.Errorf("reported winners %v, want candidate 1", got)
	}
	if _, _, ok := h.gateway.Object(api.finished["job-1"]); !ok {
		t.Error("the finished candidate was not stored")
	}
}

func TestRaceWithNoBytesFailsTheJob(t *testing.T) {
	api := newFakeAPI(raceTask("job-1", "dead", "dead", "dead"))
	h := start(t, api, pacedFetcher{size: 4096, steps: 4}, 1, options{raceWindow: 50 * time.Millisecond})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.failures["job-1"]; len(got) != 1 || !strings.Contains(got[0], errNoBytes.Error()) {
		t.Errorf("failures = %v, want one race failure", got)
	}
	if len(api.winners) != 0 {
		t.Errorf("reported a winner: %v", api.winners)
	}
	h.assertTempEmpty(t)
}

func TestStuckPlayNowCandidateMovesToNext(t *testing.T) {
	path, _ := localFile(t, 1000)
	stuck := task("job-1", "dead")
	stuck.Mode = cinemav1.RequestMode_REQUEST_MODE_ASAP
	api := newFakeAPI(stuck)
	api.nextTasks["job-1"] = []*cinemav1.DownloadTask{task("job-1", "good")}
	fetcher := byURL{"dead": pacedFetcher{size: 4096, steps: 4}, "good": localFetcher{path}}
	h := start(t, api, fetcher, 1, options{playNowStall: 50 * time.Millisecond})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.failures["job-1"]; len(got) != 1 || !strings.Contains(got[0], errNoProgress.Error()) {
		t.Errorf("failures = %v, want one no-progress failure", got)
	}
	if _, _, ok := h.gateway.Object(api.finished["job-1"]); !ok {
		t.Error("next candidate was not stored")
	}
}

// byURL sends each link to its own fetcher.
type byURL map[string]fetch.Fetcher

func (b byURL) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	return b[task.GetLocation().GetHttpsUrl()].Fetch(ctx, task, dir, space, report)
}

// stepFetcher reports one new byte after each wait in gaps, then waits until cancelled.
type stepFetcher struct{ gaps []time.Duration }

func (s stepFetcher) Fetch(ctx context.Context, _ *cinemav1.DownloadTask, _ string, _ fetch.Space, report fetch.Reporter) (string, error) {
	for i, gap := range s.gaps {
		select {
		case <-time.After(gap):
			report.Progress(uint64(i+1), 100)
		case <-ctx.Done():
			return "", context.Cause(ctx)
		}
	}
	<-ctx.Done()
	return "", context.Cause(ctx)
}

func TestPlayNowCandidateFailsAfter30SecondsWithoutProgress(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		// Progress every 29 seconds keeps it alive; the candidate fails 30 seconds after the last.
		w := New(nil, nil, stepFetcher{gaps: []time.Duration{29 * time.Second, 29 * time.Second}}, nil, nil, nil, Config{}, nil)
		asap := &cinemav1.DownloadTask{Mode: cinemav1.RequestMode_REQUEST_MODE_ASAP}
		began := time.Now()
		_, err := w.fetch(t.Context(), asap, t.TempDir(), nil, newLease(asap), discardLog)
		if !errors.Is(err, errNoProgress) {
			t.Fatalf("err = %v, want no progress", err)
		}
		if got, want := time.Since(began), 58*time.Second+constants.PlayNowStallTimeout; got != want {
			t.Errorf("failed after %s, want %s", got, want)
		}
	})
}

func TestWhenReadyCandidateIgnoresThePlayNowTimeout(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		w := New(nil, nil, stepFetcher{}, nil, nil, nil, Config{}, nil)
		ctx, cancel := context.WithTimeout(t.Context(), time.Hour)
		defer cancel()
		_, err := w.fetch(ctx, &cinemav1.DownloadTask{}, t.TempDir(), nil, newLease(&cinemav1.DownloadTask{}), discardLog)
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("err = %v, want it to run until its context ended", err)
		}
	})
}

func TestRaceFinishesEarlyWhenCandidateReady(t *testing.T) {
	path, _ := localFile(t, 128)
	fr := &fakeRelay{
		ready: func(_, key string) bool {
			return filepath.Base(key) == constants.RaceDirPrefix+"1"
		},
	}
	won := make(chan struct{})
	fetcher := fetchFunc(func(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
		report.Progress(100, 1000)
		if filepath.Base(dir) == constants.RaceDirPrefix+"1" {
			select {
			case <-won:
				return localFetcher{path}.Fetch(ctx, task, dir, space, report)
			case <-ctx.Done():
				return "", context.Cause(ctx)
			}
		}
		<-ctx.Done()
		return "", context.Cause(ctx)
	})
	api := newFakeAPI(raceTask("job-early", "https://example.com/slow.mp4", "https://example.com/fast.mp4"))
	api.onWinner = func(string) { close(won) }
	began := time.Now()
	h := start(t, api, fetcher, 1, options{raceWindow: 10 * time.Second, relay: fr})
	h.waitDone(t, 1)
	elapsed := time.Since(began)
	h.shutdown()

	if elapsed >= 5*time.Second {
		t.Fatalf("race took %s, want early exit well before 10s RaceWindow", elapsed)
	}
	api.mu.Lock()
	defer api.mu.Unlock()
	if !slices.Equal(api.winners["job-early"], []uint32{1}) {
		t.Errorf("winners = %v, want [1]", api.winners["job-early"])
	}
}

// waitingRacers returns n racers that are all waiting for temp disk space.
func waitingRacers(n int) []*racer {
	racers := make([]*racer, n)
	for i := range racers {
		racers[i] = &racer{index: uint32(i), done: make(chan struct{})}
		racers[i].waiting.Store(true)
	}
	return racers
}

// endRacers closes each racer's done, so pickWinner's watchers exit before the test ends.
func endRacers(racers []*racer) {
	for _, r := range racers {
		close(r.done)
	}
}

func TestRaceWaitsPastItsWindowWhileRacersWaitForDisk(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		w := New(nil, nil, nil, nil, nil, nil, Config{}, nil)
		racers := waitingRacers(2)
		defer endRacers(racers)
		l := newLease(&cinemav1.DownloadTask{Race: []*cinemav1.RaceCandidate{{}, {}}})
		var stepWhileWaiting cinemav1.DownloadStep
		go func() {
			time.Sleep(constants.RaceWindow + 25*time.Second)
			stepWhileWaiting = l.currentStep()
			racers[1].waiting.Store(false)
			racers[1].Progress(10, 100)
		}()
		winner, err := w.pickWinner(t.Context(), "job-1", racers, l)
		if err != nil || winner != racers[1] {
			t.Fatalf("winner = %v, err = %v, want candidate 1", winner, err)
		}
		if stepWhileWaiting != cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_DISK {
			t.Fatalf("step while every racer waited = %v, want waiting for disk", stepWhileWaiting)
		}
	})
}

func TestRaceGetsAFreshWindowAfterWaitingForDisk(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		w := New(nil, nil, nil, nil, nil, nil, Config{}, nil)
		racers := waitingRacers(2)
		defer endRacers(racers)
		gotSpace := constants.RaceWindow + 25*time.Second + time.Second/2
		go func() {
			time.Sleep(gotSpace)
			racers[0].waiting.Store(false)
			racers[1].waiting.Store(false)
		}()
		began := time.Now()
		_, err := w.pickWinner(t.Context(), "job-1", racers, newLease(&cinemav1.DownloadTask{}))
		if !errors.Is(err, errNoBytes) {
			t.Fatalf("err = %v, want no bytes", err)
		}
		// The wait is noticed on the next 1 second check, then a full window runs.
		if got, want := time.Since(began), gotSpace+time.Second/2+constants.RaceWindow; got != want {
			t.Errorf("race ended after %s, want %s", got, want)
		}
	})
}

func TestFailedRacerGivesBackItsSpace(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		disk := fakeDisk(1000 * constants.ConversionSpaceFactor)
		w := New(nil, nil, fetchFunc(func(ctx context.Context, _ *cinemav1.DownloadTask, _ string, space fetch.Space, _ fetch.Reporter) (string, error) {
			if err := space.Reserve(ctx, 100); err != nil {
				return "", err
			}
			return "", errors.New("source refused")
		}), nil, nil, nil, Config{}, nil)
		w.disk = disk
		task := raceTask("job-1", "https://example.com/a.mp4")
		r, err := w.startRacer(t.Context(), task, task.GetRace()[0], t.TempDir(), time.Now(), discardLog)
		if err != nil {
			t.Fatal(err)
		}
		<-r.done
		// A second racer can take the whole disk only if the failed one gave its space back.
		ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
		defer cancel()
		if err := disk.Space("", discardLog).Reserve(ctx, 1000); err != nil {
			t.Errorf("whole disk not free after the racer failed: %v", err)
		}
	})
}

// fakeDisk returns an empty disk of the given size with no floor, whatever the real disk holds.
func fakeDisk(size uint64) *tempdisk.Disk {
	return tempdisk.NewWithUsage(func() (tempdisk.Usage, error) {
		return tempdisk.Usage{Total: size, Free: size}, nil
	}, 0)
}

// fullDisk returns a disk whose space is held by a hog until the returned func frees it.
func fullDisk(t *testing.T) (*tempdisk.Disk, func()) {
	disk := fakeDisk(100)
	hog := disk.Space("", discardLog)
	if err := hog.Reserve(t.Context(), 100/constants.ConversionSpaceFactor); err != nil {
		t.Fatal(err)
	}
	return disk, hog.Close
}

// reserveThen reserves 10 bytes, waiting while the disk is full, then runs after.
func reserveThen(after func(ctx context.Context, report fetch.Reporter) error) fetchFunc {
	return func(ctx context.Context, _ *cinemav1.DownloadTask, _ string, space fetch.Space, report fetch.Reporter) (string, error) {
		if err := space.Reserve(ctx, 10); err != nil {
			return "", err
		}
		return "movie.mp4", after(ctx, report)
	}
}

func TestPlayNowCandidateWaitingForDiskIsNotStalled(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		disk, free := fullDisk(t)
		w := New(nil, nil, reserveThen(func(_ context.Context, report fetch.Reporter) error {
			report.Progress(10, 10)
			return nil
		}), nil, nil, nil, Config{}, nil)
		go func() {
			time.Sleep(3 * constants.PlayNowStallTimeout)
			free()
		}()
		asap := &cinemav1.DownloadTask{Mode: cinemav1.RequestMode_REQUEST_MODE_ASAP}
		began := time.Now()
		if _, err := w.fetch(t.Context(), asap, t.TempDir(), disk.Space("", discardLog), newLease(asap), discardLog); err != nil {
			t.Fatalf("err = %v, want the candidate to finish once space was free", err)
		}
		if got, want := time.Since(began), 3*constants.PlayNowStallTimeout; got != want {
			t.Errorf("finished after %s, want %s", got, want)
		}
	})
}

func TestPlayNowCandidateStallsAfterGettingDiskSpace(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		disk, free := fullDisk(t)
		w := New(nil, nil, reserveThen(func(ctx context.Context, _ fetch.Reporter) error {
			<-ctx.Done()
			return context.Cause(ctx)
		}), nil, nil, nil, Config{}, nil)
		go func() {
			time.Sleep(3 * constants.PlayNowStallTimeout)
			free()
		}()
		asap := &cinemav1.DownloadTask{Mode: cinemav1.RequestMode_REQUEST_MODE_ASAP}
		began := time.Now()
		_, err := w.fetch(t.Context(), asap, t.TempDir(), disk.Space("", discardLog), newLease(asap), discardLog)
		if !errors.Is(err, errNoProgress) {
			t.Fatalf("err = %v, want no progress", err)
		}
		// A full stall timeout runs once space is held.
		if got, want := time.Since(began), 4*constants.PlayNowStallTimeout; got != want {
			t.Errorf("failed after %s, want %s", got, want)
		}
	})
}

func TestRaceWaitsForASiblingToFreeDiskSpace(t *testing.T) {
	// The harness disk is 1 GiB and each reservation is three times its source for what is
	// converted from it, so the second racer waits for disk until the first one stalls out and
	// gives its space back.
	path, _ := localFile(t, 128)
	fetcher := fetchFunc(func(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
		if err := space.Reserve(ctx, 200<<20); err != nil {
			return "", err
		}
		if filepath.Base(dir) == constants.RaceDirPrefix+"0" {
			<-ctx.Done()
			return "", context.Cause(ctx)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		report.Progress(uint64(len(data)), uint64(len(data)))
		dst := filepath.Join(dir, filepath.Base(path))
		return dst, os.WriteFile(dst, data, 0o600)
	})
	api := newFakeAPI(raceTask("job-1", "https://example.com/a.mp4", "https://example.com/b.mp4"))
	h := start(t, api, fetcher, 1, options{raceWindow: 50 * time.Millisecond, playNowStall: 300 * time.Millisecond})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.winners["job-1"]; !slices.Equal(got, []uint32{1}) {
		t.Errorf("reported winners %v, want candidate 1", got)
	}
	if len(api.failures) != 0 {
		t.Errorf("failures = %v, want none", api.failures)
	}
	if _, _, ok := h.gateway.Object(api.finished["job-1"]); !ok {
		t.Error("the candidate that waited for disk was not stored")
	}
	h.assertTempEmpty(t)
}
