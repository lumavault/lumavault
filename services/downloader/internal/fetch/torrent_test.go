package fetch

import (
	"bytes"
	"context"
	"errors"
	"math/rand/v2"
	"os"
	"path/filepath"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
)

const testPieceLength = 16 << 10

func randomBytes(n int) []byte {
	b := make([]byte, n)
	r := rand.New(rand.NewPCG(uint64(n), 1))
	for i := range b {
		b[i] = byte(r.Uint32())
	}
	return b
}

// leecher returns a Torrent fetcher on a fresh offline client that may reach local trackers.
func leecher(t *testing.T) Torrent {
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
	return Torrent{Client: client, PollInterval: 10 * time.Millisecond, StallTimeout: 10 * time.Second}
}

func torrentTask(infoHash string, index *uint32, trackers ...string) *cinemav1.DownloadTask {
	return &cinemav1.DownloadTask{JobId: "job", Location: &cinemav1.DownloadLocation{
		Location: &cinemav1.DownloadLocation_Torrent{Torrent: &cinemav1.TorrentLocation{
			InfoHash: infoHash, FileIndex: index, Trackers: trackers,
		}},
	}}
}

// writtenBytes counts bytes of the seeded data that landed in path. Unwritten parts read as
// zeros, so only nonzero bytes that match count.
func writtenBytes(t *testing.T, path string, want []byte) int {
	t.Helper()
	got, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for i := range min(len(got), len(want)) {
		if got[i] != 0 && got[i] == want[i] {
			n++
		}
	}
	return n
}

func TestTorrentFetchesOnlyTheChosenFile(t *testing.T) {
	// Sizes off the piece grid, so the chosen file shares pieces with both neighbors.
	files := []seedtest.File{
		{Path: "Season 1/Show.S01E01.mkv", Data: randomBytes(400_001)},
		{Path: "Season 1/Show.S01E02.mkv", Data: randomBytes(300_007)},
		{Path: "Season 1/Show.S01E03.mkv", Data: randomBytes(400_003)},
	}
	seed := seedtest.Start(t, files, seedtest.Options{Name: "Show S01", PieceLength: testPieceLength})
	dir := t.TempDir()
	space := &fakeSpace{}
	index := uint32(1)

	path, err := leecher(t).Fetch(context.Background(), torrentTask(seed.InfoHash, &index, seed.Tracker), dir, space, noProgress)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(dir, "Show S01", "Season 1", "Show.S01E02.mkv"); path != want {
		t.Errorf("path = %s, want %s", path, want)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, files[1].Data) {
		t.Error("chosen file does not match the seeded one")
	}
	if len(space.reserved) != 1 || space.reserved[0] < uint64(len(files[1].Data)) {
		t.Errorf("reserved %v, want one reservation of at least the file size", space.reserved)
	}
	// Neighbors hold at most the boundary pieces they share with the chosen file.
	for _, f := range []seedtest.File{files[0], files[2]} {
		written := writtenBytes(t, filepath.Join(dir, "Show S01", f.Path), f.Data)
		if written > 2*testPieceLength {
			t.Errorf("%s got %d of its bytes, want at most the shared pieces", f.Path, written)
		}
	}
}

func TestTorrentWithoutIndexPicksTheLargestVideo(t *testing.T) {
	files := []seedtest.File{
		{Path: "extras.iso", Data: randomBytes(300_000)},
		{Path: "movie.mkv", Data: randomBytes(200_000)},
		{Path: "sample.mkv", Data: randomBytes(20_000)},
	}
	seed := seedtest.Start(t, files, seedtest.Options{Name: "Movie", PieceLength: testPieceLength})
	path, err := leecher(t).Fetch(context.Background(), torrentTask(seed.InfoHash, nil, seed.Tracker), t.TempDir(), &fakeSpace{}, noProgress)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(path) != "movie.mkv" {
		t.Errorf("picked %s, want movie.mkv", path)
	}
}

func TestTorrentWithNoPeersStalls(t *testing.T) {
	f := leecher(t)
	f.StallTimeout = 200 * time.Millisecond
	hash := "0123456789abcdef0123456789abcdef01234567"
	_, err := f.Fetch(context.Background(), torrentTask(hash, nil), t.TempDir(), &fakeSpace{}, noProgress)
	if !errors.Is(err, errStalled) {
		t.Errorf("err = %v, want a stall", err)
	}
}

func TestTorrentIndexPastTheFilesFails(t *testing.T) {
	seed := seedtest.Start(t, []seedtest.File{{Path: "a.mkv", Data: randomBytes(1000)}, {Path: "b.mkv", Data: randomBytes(1000)}},
		seedtest.Options{Name: "Pack"})
	index := uint32(5)
	space := &fakeSpace{}
	_, err := leecher(t).Fetch(context.Background(), torrentTask(seed.InfoHash, &index, seed.Tracker), t.TempDir(), space, noProgress)
	if err == nil || len(space.reserved) != 0 {
		t.Errorf("err = %v, reserved %v; want a failure before reserving", err, space.reserved)
	}
}

func TestSameTorrentWaitsForTheJobHoldingIt(t *testing.T) {
	files := []seedtest.File{{Path: "e1.mkv", Data: randomBytes(50_000)}, {Path: "e2.mkv", Data: randomBytes(50_000)}}
	seed := seedtest.Start(t, files, seedtest.Options{Name: "Pack", PieceLength: testPieceLength})
	f := leecher(t)
	first, err := f.Client.Add(context.Background(), seed.InfoHash, nil, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := f.Client.Add(ctx, seed.InfoHash, nil, t.TempDir()); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("second add err = %v, want it to wait", err)
	}
	first.Drop()
	index := uint32(1)
	path, err := f.Fetch(context.Background(), torrentTask(seed.InfoHash, &index, seed.Tracker), t.TempDir(), &fakeSpace{}, noProgress)
	if err != nil || filepath.Base(path) != "e2.mkv" {
		t.Errorf("after drop: %s, %v", path, err)
	}
}
