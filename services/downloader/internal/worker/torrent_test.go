package worker

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
)

func torrentFetcher(t *testing.T) fetch.Torrent {
	t.Helper()
	guard, err := netguard.New([]string{"127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	client, err := bittorrent.New(bittorrent.Config{Dir: t.TempDir(), Guard: guard, NoDHT: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close() })
	return fetch.Torrent{Client: client, PollInterval: 10 * time.Millisecond}
}

func torrentJob(jobID string, seed *seedtest.Seed, index uint32) *cinemav1.DownloadTask {
	return &cinemav1.DownloadTask{
		JobId: jobID, LeaseToken: "lease-" + jobID,
		Location: &cinemav1.DownloadLocation{Location: &cinemav1.DownloadLocation_Torrent{
			Torrent: &cinemav1.TorrentLocation{InfoHash: seed.InfoHash, FileIndex: &index, Trackers: []string{seed.Tracker}},
		}},
	}
}

func TestTorrentJobEndsWithStandardMP4(t *testing.T) {
	if err := convert.CheckTools(); err != nil {
		t.Skipf("skipping: %v (install ffmpeg to run the end-to-end conversion test)", err)
	}
	src := filepath.Join(t.TempDir(), "episode.mkv")
	gen := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10",
		"-f", "lavfi", "-i", "sine=duration=1", "-c:v", "mpeg4", "-c:a", "ac3", src)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	video, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	seed := seedtest.Start(t, []seedtest.File{
		{Path: "Show.S01E01.mkv", Data: make([]byte, 50_000)},
		{Path: "Show.S01E02.mkv", Data: video},
	}, seedtest.Options{Name: "Show S01"})

	api := newFakeAPI(torrentJob("job-1", seed, 1))
	h := start(t, api, fetch.ByLocation{Torrent: torrentFetcher(t)}, 6, options{converter: convert.New(1)})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if f := api.failures["job-1"]; len(f) != 0 {
		t.Fatalf("job failed: %v", f)
	}
	obj, stored, ok := h.gateway.Object(api.finished["job-1"])
	if !ok {
		t.Fatal("no object stored")
	}
	if obj.GetFilename() != "Show.S01E02.mp4" {
		t.Errorf("stored %s", obj.GetFilename())
	}
	out := filepath.Join(t.TempDir(), "stored.mp4")
	if err := os.WriteFile(out, stored, 0o600); err != nil {
		t.Fatal(err)
	}
	streams, err := convert.Probe(context.Background(), out)
	if err != nil {
		t.Fatal(err)
	}
	var codecs []string
	for _, s := range streams {
		codecs = append(codecs, s.Codec)
	}
	if !slices.Equal(codecs, []string{"h264", "aac"}) {
		t.Errorf("stored codecs %v, want h264 and aac", codecs)
	}
	h.assertTempEmpty(t)
}

func TestCancelledTorrentJobDeletesItsFiles(t *testing.T) {
	// A slow seeder keeps the download in flight long enough to cancel it.
	seed := seedtest.Start(t, []seedtest.File{{Path: "movie.mkv", Data: make([]byte, 4<<20)}},
		seedtest.Options{UploadBytesPerSecond: 256 << 10})
	api := newFakeAPI(torrentJob("job-1", seed, 0))
	h := start(t, api, torrentFetcher(t), 6)

	waitFor(t, "download to start", func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.downloaded["job-1"] > 0
	})
	if entries, _ := os.ReadDir(h.dir); len(entries) == 0 {
		t.Fatal("job wrote no temp files before the cancel")
	}
	api.mu.Lock()
	api.cancelled["job-1"] = true
	api.mu.Unlock()
	waitFor(t, "temp files to be deleted", func() bool {
		entries, err := os.ReadDir(h.dir)
		return err == nil && len(entries) == 0
	})
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.failures) != 0 || len(api.finished) != 0 {
		t.Errorf("cancelled job was failed %v or finished %v", api.failures, api.finished)
	}
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(waitTimeout)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}
