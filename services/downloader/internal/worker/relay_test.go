package worker

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/relay"
)

const relaySecret = "worker-relay-secret-0123456789abcdef"

func (a *fakeAPI) StartServingDownload(ctx context.Context, req *cinemav1.StartServingDownloadRequest) (*cinemav1.StartServingDownloadResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if req.GetFormat() != cinemav1.RelayStreamFormat_RELAY_STREAM_FORMAT_UNSPECIFIED {
		a.serving[req.GetJobId()]++
		a.servingFormat[req.GetJobId()] = req.GetFormat()
	}
	return &cinemav1.StartServingDownloadResponse{}, nil
}

// makeMedia creates a short synthetic video with ffmpeg for end-to-end relay tests.
func makeMedia(t *testing.T, name string, sec int, vcodec, acodec string) []byte {
	t.Helper()
	dst := filepath.Join(t.TempDir(), name)
	args := []string{
		"-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=" + strconv.Itoa(sec) + ":size=160x120:rate=30",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=" + strconv.Itoa(sec) + ":sample_rate=48000",
		"-c:v", vcodec, "-pix_fmt", "yuv420p",
	}
	if vcodec == "libx264" {
		args = append(args, "-g", "60", "-keyint_min", "60", "-sc_threshold", "0")
	}
	args = append(args, "-c:a", acodec, "-ac", "2", "-b:a", "192k")
	if strings.HasSuffix(name, ".mp4") {
		args = append(args, "-movflags", "+faststart")
	}
	args = append(args, dst)
	if out, err := exec.Command(constants.FFmpegBinary, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg %s failed: %v\n%s", name, err, out)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// makeNoisyMP4 encodes sec seconds of noisy video at about 2.5 Mbit/s, so its later segments sit
// megabytes into the file.
func makeNoisyMP4(t *testing.T, sec int) []byte {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "noisy.mp4")
	d := strconv.Itoa(sec)
	args := []string{
		"-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc2=duration=" + d + ":size=640x360:rate=24,noise=alls=30:allf=t",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=" + d + ":sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
		"-b:v", "2500k", "-maxrate", "2500k", "-bufsize", "5M", "-g", "48",
		"-c:a", "aac", "-ac", "2", "-movflags", "+faststart", dst,
	}
	if out, err := exec.Command(constants.FFmpegBinary, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg failed: %v\n%s", err, out)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// getRelay fetches a relay path for jobID and returns its status and body.
func getRelay(t *testing.T, base, jobID, name string) (int, []byte) {
	t.Helper()
	res, err := http.Get(base + "/v1/jobs/" + jobID + "/" + name + "?token=" + relayToken(t, jobID))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, body
}

// lastSegment returns the name of the last media segment in an HLS media playlist.
func lastSegment(t *testing.T, playlist []byte) string {
	t.Helper()
	last := ""
	for line := range strings.SplitSeq(string(playlist), "\n") {
		if name, _, ok := strings.Cut(line, "?"); ok && strings.HasPrefix(name, constants.RelayHLSSegmentPrefix) {
			last = name
		}
	}
	if last == "" {
		t.Fatalf("no segments in playlist:\n%s", playlist)
	}
	return last
}

// makePaddedMP4 builds a browser-playable faststart MP4 padded with a valid free box to size.
func makePaddedMP4(t *testing.T, size int, fill byte) []byte {
	t.Helper()
	src := makeMedia(t, "clip.mp4", 2, "libx264", "aac")
	if len(src)+8 >= size {
		return src
	}
	out := make([]byte, size)
	copy(out, src)
	padLen := size - len(src)
	binary.BigEndian.PutUint32(out[len(src):len(src)+4], uint32(padLen))
	copy(out[len(src)+4:len(src)+8], "free")
	for i := len(src) + 8; i < size; i++ {
		out[i] = fill ^ byte(i/4096)
	}
	return out
}

func asap(task *cinemav1.DownloadTask) *cinemav1.DownloadTask {
	task.Mode = cinemav1.RequestMode_REQUEST_MODE_ASAP
	return task
}

func waitForQuality(task *cinemav1.DownloadTask) *cinemav1.DownloadTask {
	task.Mode = cinemav1.RequestMode_REQUEST_MODE_WAIT_FOR_QUALITY
	return task
}

// relayToken signs a relay token the way apps/api does.
func relayToken(t *testing.T, jobID string) string {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"k": "rl", "exp": time.Now().Add(time.Hour).Unix(), "job": jobID, "usr": "viewer"})
	if err != nil {
		t.Fatal(err)
	}
	body := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, []byte(relaySecret))
	mac.Write([]byte(constants.RelayTokenPrefix + body))
	return constants.RelayTokenPrefix + body + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func TestPlayNowTorrentStreamsWhileItDownloads(t *testing.T) {
	data := makeNoisyMP4(t, 12)
	// A slow seeder keeps the download running while the player reads far ahead.
	seed := seedtest.Start(t, []seedtest.File{{Path: "movie.mp4", Data: data}},
		seedtest.Options{PieceLength: 64 << 10, UploadBytesPerSecond: 512 << 10})
	rl, err := relay.New([]byte(relaySecret), nil)
	if err != nil {
		t.Fatal(err)
	}
	rl.PollInterval = 10 * time.Millisecond
	player := httptest.NewServer(rl)
	t.Cleanup(player.Close)
	fetcher := torrentFetcher(t)
	fetcher.Relay = rl

	api := newFakeAPI(asap(torrentJob("job-1", seed, 0)))
	h := start(t, api, fetcher, 6, options{relay: rl})

	waitFor(t, "the relay to be served", func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.serving["job-1"] > 0
	})
	code, playlist := getRelay(t, player.URL, "job-1", "video.m3u8")
	if code != http.StatusOK {
		t.Fatalf("video playlist status %d", code)
	}
	last := lastSegment(t, playlist)
	if code, seg := getRelay(t, player.URL, "job-1", last); code != http.StatusOK || len(seg) == 0 {
		t.Fatalf("seek far ahead to %s: status %d, %d bytes", last, code, len(seg))
	}
	api.mu.Lock()
	finishedEarly := api.finished["job-1"] != ""
	api.mu.Unlock()
	if finishedEarly {
		t.Error("job finished before the far seek was served; the seeder is too fast for this test")
	}

	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	_, stored, ok := h.gateway.Object(api.finished["job-1"])
	api.mu.Unlock()
	if !ok || !bytes.Equal(stored, data) {
		t.Fatal("stored file does not match the torrent")
	}
	// Ended jobs keep their file for the player.
	kept := filepath.Join(fetcher.Client.Dir(), constants.TorrentsDirName, seed.InfoHash, "movie.mp4")
	if _, err := os.Stat(kept); err != nil {
		t.Fatalf("finished job's file is gone at once: %v", err)
	}
	if code, _ := getRelay(t, player.URL, "job-1", "index.m3u8"); code != http.StatusOK {
		t.Errorf("finished job status %d, want 200", code)
	}
	rl.Close()
	if _, err := os.Stat(kept); !os.IsNotExist(err) {
		t.Errorf("file still on disk after the relay let go: %v", err)
	}
}

// fakeRelay records what the worker asks of the relay.
type fakeRelay struct {
	mu      sync.Mutex
	stalled bool
	ready   func(jobID, key string) bool
	calls   []string
	// servable, when set, holds WaitServable until it closes.
	servable chan struct{}
}

func (f *fakeRelay) WaitServable(ctx context.Context, jobID, _ string, _, _ bool) error {
	f.record("wait " + jobID)
	if f.servable != nil {
		select {
		case <-f.servable:
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
	return nil
}

func (f *fakeRelay) Stalled(string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stalled
}

func (f *fakeRelay) Promote(jobID, _ string) { f.record("promote " + jobID) }
func (f *fakeRelay) CandidateReady(jobID, key string) bool {
	if f.ready != nil {
		return f.ready(jobID, key)
	}
	return false
}
func (f *fakeRelay) Drop(jobID string)   { f.record("drop " + jobID) }
func (f *fakeRelay) Retire(jobID string) { f.record("retire " + jobID) }

func (f *fakeRelay) record(call string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, call)
}

func (f *fakeRelay) called() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

func TestWorkerReportsStallsAndEndsRelayUse(t *testing.T) {
	path, _ := localFile(t, 1000)
	fr := &fakeRelay{stalled: true}
	torrentTask := asap(&cinemav1.DownloadTask{
		JobId: "job-1", LeaseToken: "lease-job-1",
		Location: &cinemav1.DownloadLocation{Location: &cinemav1.DownloadLocation_Torrent{
			Torrent: &cinemav1.TorrentLocation{InfoHash: "0123456789abcdef0123456789abcdef01234567"},
		}},
	})
	api := newFakeAPI(torrentTask)
	api.nextTasks["job-1"] = []*cinemav1.DownloadTask{asap(task("job-1", "https://example.com/next.mp4"))}
	fetcher := &firstFails{inner: localFetcher{path}, block: make(chan struct{})}
	h := start(t, api, fetcher, 1, options{relay: fr})

	waitFor(t, "a stalled progress report", func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.stalled["job-1"] && api.serving["job-1"] > 0
	})
	close(fetcher.block)
	h.waitDone(t, 1)
	h.shutdown()
	// Waits run in the background, so only the order of the rest is fixed.
	got := slices.DeleteFunc(fr.called(), func(c string) bool { return c == "wait job-1" })
	want := []string{"promote job-1", "drop job-1", "promote job-1", "retire job-1"}
	if !slices.Equal(got, want) {
		t.Errorf("relay calls %v, want %v", got, want)
	}
}

// firstFails holds its first fetch until block closes, then fails it; later fetches succeed.
type firstFails struct {
	inner localFetcher
	block chan struct{}
	mu    sync.Mutex
	n     int
}

func (f *firstFails) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	f.mu.Lock()
	f.n++
	first := f.n == 1
	f.mu.Unlock()
	if first {
		<-f.block
		return "", io.ErrUnexpectedEOF
	}
	return f.inner.Fetch(ctx, task, dir, space, report)
}

func TestPlayNowRaceServesOnlyTheWinner(t *testing.T) {
	fastData := makePaddedMP4(t, 2<<20, 0x11)
	slowData := makePaddedMP4(t, 2<<20, 0x22)
	fast := seedtest.Start(t, []seedtest.File{{Path: "fast.mp4", Data: fastData}},
		seedtest.Options{PieceLength: 64 << 10, UploadBytesPerSecond: 2 << 20})
	slow := seedtest.Start(t, []seedtest.File{{Path: "slow.mp4", Data: slowData}},
		seedtest.Options{PieceLength: 64 << 10, UploadBytesPerSecond: 32 << 10})
	rl, err := relay.New([]byte(relaySecret), nil)
	if err != nil {
		t.Fatal(err)
	}
	rl.PollInterval = 10 * time.Millisecond
	fetcher := torrentFetcher(t)
	fetcher.Relay = rl

	race := asap(&cinemav1.DownloadTask{JobId: "job-1", LeaseToken: "lease-job-1"})
	for i, seed := range []*seedtest.Seed{slow, fast} {
		index := uint32(0)
		race.Race = append(race.Race, &cinemav1.RaceCandidate{
			CandidateIndex: uint32(i),
			Location: &cinemav1.DownloadLocation{Location: &cinemav1.DownloadLocation_Torrent{
				Torrent: &cinemav1.TorrentLocation{InfoHash: seed.InfoHash, FileIndex: &index, Trackers: []string{seed.Tracker}},
			}},
		})
	}
	api := newFakeAPI(race)
	h := start(t, api, fetcher, 1, options{relay: rl, raceWindow: 500 * time.Millisecond})
	h.waitDone(t, 1)
	h.shutdown()
	t.Cleanup(rl.Close)

	api.mu.Lock()
	served, winners := api.serving["job-1"], api.winners["job-1"]
	api.mu.Unlock()
	if !slices.Equal(winners, []uint32{1}) || served == 0 {
		t.Fatalf("winners %v, StartServingDownload calls %d; want the fast candidate served", winners, served)
	}
	player := httptest.NewServer(rl)
	t.Cleanup(player.Close)
	if code, _ := getRelay(t, player.URL, "job-1", "index.m3u8"); code != http.StatusOK {
		t.Fatalf("served status %d; want the winner served", code)
	}
	torrents := filepath.Join(fetcher.Client.Dir(), constants.TorrentsDirName)
	if _, err := os.Stat(filepath.Join(torrents, slow.InfoHash)); !os.IsNotExist(err) {
		t.Errorf("the losing candidate's files are still on disk: %v", err)
	}
	if _, err := os.Stat(filepath.Join(torrents, fast.InfoHash)); err != nil {
		t.Errorf("the winner's file is gone: %v", err)
	}
}

func TestPlayNowMKVWithAC3ServesAsHLS(t *testing.T) {
	mkv := makeMedia(t, "movie.mkv", 12, "libx264", "ac3")
	seed := seedtest.Start(t, []seedtest.File{{Path: "movie.mkv", Data: mkv}},
		seedtest.Options{PieceLength: 64 << 10})
	rl, err := relay.New([]byte(relaySecret), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rl.Close)
	rl.PollInterval = 10 * time.Millisecond
	player := httptest.NewServer(rl)
	t.Cleanup(player.Close)
	fetcher := torrentFetcher(t)
	fetcher.Relay = rl

	api := newFakeAPI(asap(torrentJob("job-hls", seed, 0)))
	h := start(t, api, fetcher, 1, options{relay: rl})

	waitFor(t, "HLS relay to be announced", func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.serving["job-hls"] > 0
	})
	api.mu.Lock()
	gotFormat := api.servingFormat["job-hls"]
	api.mu.Unlock()
	if gotFormat != cinemav1.RelayStreamFormat_RELAY_STREAM_FORMAT_HLS {
		t.Fatalf("StartServingDownload format = %v, want HLS", gotFormat)
	}

	tok := relayToken(t, "job-hls")
	res, err := http.Get(player.URL + "/v1/jobs/job-hls/video.m3u8?token=" + tok)
	if err != nil {
		t.Fatal(err)
	}
	pl, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || !strings.Contains(string(pl), "seg-0.m4s?token="+tok) {
		t.Fatalf("playlist status %d:\n%s", res.StatusCode, pl)
	}

	for _, name := range []string{"init.mp4", "seg-0.m4s", "seg-1.m4s"} {
		res, err := http.Get(player.URL + "/v1/jobs/job-hls/" + name + "?token=" + tok)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusOK || len(body) == 0 {
			t.Fatalf("%s status %d, %d bytes", name, res.StatusCode, len(body))
		}
	}

	h.waitDone(t, 1)
	h.shutdown()
}

func TestPlayNowUnsupportedVideoFailsCandidate(t *testing.T) {
	// First candidate needs video re-encoding (mpeg4), second is a browser-playable MP4.
	bad := makeMedia(t, "xvid.mkv", 2, "mpeg4", "aac")
	good := makeMedia(t, "good.mp4", 2, "libx264", "aac")
	badSeed := seedtest.Start(t, []seedtest.File{{Path: "xvid.mkv", Data: bad}},
		seedtest.Options{PieceLength: 32 << 10})
	goodSeed := seedtest.Start(t, []seedtest.File{{Path: "good.mp4", Data: good}},
		seedtest.Options{PieceLength: 32 << 10})
	rl, err := relay.New([]byte(relaySecret), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rl.Close)
	rl.PollInterval = 10 * time.Millisecond
	fetcher := torrentFetcher(t)
	fetcher.Relay = rl

	api := newFakeAPI(asap(torrentJob("job-bad", badSeed, 0)))
	api.nextTasks["job-bad"] = []*cinemav1.DownloadTask{asap(torrentJob("job-bad", goodSeed, 0))}
	h := start(t, api, fetcher, 1, options{relay: rl})
	h.waitDone(t, 1)
	h.shutdown()

	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.failures["job-bad"]) != 1 || !strings.Contains(api.failures["job-bad"][0], "re-encoding") {
		t.Fatalf("failures = %v, want 1 video re-encoding failure", api.failures["job-bad"])
	}
	if api.finished["job-bad"] == "" {
		t.Fatal("job did not finish with the second candidate")
	}
	if api.servingFormat["job-bad"] != cinemav1.RelayStreamFormat_RELAY_STREAM_FORMAT_HLS {
		t.Errorf("second candidate format = %v, want HLS", api.servingFormat["job-bad"])
	}
}

func TestWaitForQualityServesFromTheRelay(t *testing.T) {
	data := makeMedia(t, "movie.mp4", 2, "libx264", "aac")
	seed := seedtest.Start(t, []seedtest.File{{Path: "movie.mp4", Data: data}},
		seedtest.Options{PieceLength: 32 << 10})
	rl, err := relay.New([]byte(relaySecret), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rl.Close)
	rl.PollInterval = 10 * time.Millisecond
	player := httptest.NewServer(rl)
	t.Cleanup(player.Close)
	fetcher := torrentFetcher(t)
	fetcher.Relay = rl

	api := newFakeAPI(waitForQuality(torrentJob("job-wfq", seed, 0)))
	h := start(t, api, fetcher, 1, options{relay: rl})
	h.waitDone(t, 1)
	h.shutdown()

	api.mu.Lock()
	served, finished := api.serving["job-wfq"], api.finished["job-wfq"]
	api.mu.Unlock()
	if served == 0 || finished == "" {
		t.Fatalf("StartServingDownload calls %d, finished %q; want served and stored", served, finished)
	}
	for _, name := range []string{"index.m3u8", "init.mp4", "seg-0.m4s"} {
		if code, body := getRelay(t, player.URL, "job-wfq", name); code != http.StatusOK || len(body) == 0 {
			t.Fatalf("%s: status %d, %d bytes", name, code, len(body))
		}
	}
}

func TestWaitForQualityUnsupportedVideoStoresWithoutServing(t *testing.T) {
	bad := makeMedia(t, "xvid.mkv", 2, "mpeg4", "aac")
	seed := seedtest.Start(t, []seedtest.File{{Path: "xvid.mkv", Data: bad}},
		seedtest.Options{PieceLength: 32 << 10})
	rl, err := relay.New([]byte(relaySecret), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rl.Close)
	rl.PollInterval = 10 * time.Millisecond
	fetcher := torrentFetcher(t)
	fetcher.Relay = rl

	api := newFakeAPI(waitForQuality(torrentJob("job-xvid", seed, 0)))
	h := start(t, api, fetcher, 1, options{relay: rl})
	h.waitDone(t, 1)
	h.shutdown()

	api.mu.Lock()
	failures, served, finished := api.failures["job-xvid"], api.serving["job-xvid"], api.finished["job-xvid"]
	api.mu.Unlock()
	if len(failures) != 0 || served != 0 || finished == "" {
		t.Fatalf("failures %v, StartServingDownload calls %d, finished %q; want stored without serving", failures, served, finished)
	}
	kept := filepath.Join(fetcher.Client.Dir(), constants.TorrentsDirName, seed.InfoHash)
	if _, err := os.Stat(kept); !os.IsNotExist(err) {
		t.Errorf("the unserved file is kept after the job ended: %v", err)
	}
}
