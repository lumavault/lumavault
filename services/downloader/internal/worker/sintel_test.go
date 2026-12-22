package worker

import (
	"os"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
)

// Sintel is a Blender open movie under CC BY 3.0, so it is free to download for this test.
const (
	sintelInfoHash = "08ada5a7a6183aae1e09d831df6748d566095a10"
	sintelEnv      = "LUMAVAULT_SINTEL_TEST"
)

var sintelTrackers = []string{
	"udp://tracker.opentrackr.org:1337/announce",
	"udp://explodie.org:6969",
	"udp://tracker.leechers-paradise.org:6969",
}

// TestSintelTorrentEndsWithHLSPieces downloads the real Sintel torrent from the public swarm,
// so it runs only when asked: LUMAVAULT_SINTEL_TEST=1 go test ./internal/worker -run Sintel -v
func TestSintelTorrentEndsWithHLSPieces(t *testing.T) {
	if os.Getenv(sintelEnv) == "" {
		t.Skipf("skipping: set %s=1 to download Sintel from the public swarm", sintelEnv)
	}
	if err := convert.CheckTools(); err != nil {
		t.Skip(err)
	}
	guard, err := netguard.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client, err := bittorrent.New(bittorrent.Config{Dir: t.TempDir(), Guard: guard})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	api := newFakeAPI(&cinemav1.DownloadTask{
		JobId: "sintel", LeaseToken: "lease",
		Location: &cinemav1.DownloadLocation{Location: &cinemav1.DownloadLocation_Torrent{
			Torrent: &cinemav1.TorrentLocation{InfoHash: sintelInfoHash, Trackers: sintelTrackers},
		}},
	})
	h := start(t, api, fetch.ByLocation{Torrent: fetch.Torrent{Client: client}}, 6, options{converter: convert.New(1)})
	select {
	case <-api.done:
	case <-time.After(10 * time.Minute):
		t.Fatal("Sintel did not finish in 10 minutes")
	}
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()
	if f := api.failures["sintel"]; len(f) != 0 {
		t.Fatalf("job failed: %v", f)
	}
	finish := api.finishes["sintel"]
	codecs := h.storedCodecs(t, finish)
	t.Logf("stored %s, codecs %v", finish.GetFilename(), codecs)
	if len(codecs) < 2 || codecs[0] != "h264" {
		t.Errorf("stored %s with codecs %v, want H.264 video and its audio", finish.GetFilename(), codecs)
	}
	h.assertTempEmpty(t)
}
