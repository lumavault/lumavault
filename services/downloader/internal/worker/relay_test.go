package worker

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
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
	if req.GetFormat() == cinemav1.RelayStreamFormat_RELAY_STREAM_FORMAT_FILE {
		a.serving[req.GetJobId()]++
	}
	return &cinemav1.StartServingDownloadResponse{}, nil
}

func asap(task *cinemav1.DownloadTask) *cinemav1.DownloadTask {
	task.Mode = cinemav1.RequestMode_REQUEST_MODE_ASAP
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
	data := bytes.Repeat([]byte("0123456789abcdef"), (4<<20)/16)
	for i := range data {
		data[i] ^= byte(i / 4096)
	}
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
	req, err := http.NewRequest(http.MethodGet, player.URL+"/v1/jobs/job-1/stream?token="+relayToken(t, "job-1"), nil)
	if err != nil {
		t.Fatal(err)
	}
	from := len(data) - 100_000
	req.Header.Set("Range", "bytes="+strconv.Itoa(from)+"-")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusPartialContent || !bytes.Equal(got, data[from:]) {
		t.Fatalf("seek far ahead: status %d, %d bytes, match %v", res.StatusCode, len(got), bytes.Equal(got, data[from:]))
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
	res, err = http.Get(player.URL + "/v1/jobs/job-1/stream?token=" + relayToken(t, "job-1"))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Errorf("finished job status %d, want 200", res.StatusCode)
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
	calls   []string
}

func (f *fakeRelay) WaitServable(ctx context.Context, jobID string) error {
	f.record("wait " + jobID)
	return nil
}

func (f *fakeRelay) Stalled(string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stalled
}

func (f *fakeRelay) Promote(jobID, _ string) { f.record("promote " + jobID) }
func (f *fakeRelay) Drop(jobID string)       { f.record("drop " + jobID) }
func (f *fakeRelay) Retire(jobID string)     { f.record("retire " + jobID) }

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

func (f *firstFails) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, progress fetch.Progress) (string, error) {
	f.mu.Lock()
	f.n++
	first := f.n == 1
	f.mu.Unlock()
	if first {
		<-f.block
		return "", io.ErrUnexpectedEOF
	}
	return f.inner.Fetch(ctx, task, dir, space, progress)
}

func TestPlayNowRaceServesOnlyTheWinner(t *testing.T) {
	fastData := bytes.Repeat([]byte("fast"), (2<<20)/4)
	slowData := bytes.Repeat([]byte("slow"), (2<<20)/4)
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
	res, err := http.Get(player.URL + "/v1/jobs/job-1/stream?token=" + relayToken(t, "job-1"))
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || !bytes.Equal(got, fastData) {
		t.Fatalf("served status %d, %d bytes; want the winner's file", res.StatusCode, len(got))
	}
	torrents := filepath.Join(fetcher.Client.Dir(), constants.TorrentsDirName)
	if _, err := os.Stat(filepath.Join(torrents, slow.InfoHash)); !os.IsNotExist(err) {
		t.Errorf("the losing candidate's files are still on disk: %v", err)
	}
	if _, err := os.Stat(filepath.Join(torrents, fast.InfoHash)); err != nil {
		t.Errorf("the winner's file is gone: %v", err)
	}
}
