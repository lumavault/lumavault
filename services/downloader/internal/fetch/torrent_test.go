package fetch

import (
	"bytes"
	"context"
	"errors"
	"math/rand/v2"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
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
	f := leecher(t)
	// Holding the torrent open keeps its shared copy around to inspect after the fetch.
	held, err := f.Client.Add(seed.InfoHash, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Drop()

	report := &choiceRecorder{}
	path, err := f.Fetch(context.Background(), torrentTask(seed.InfoHash, &index, seed.Tracker), dir, space, report)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(dir, "Show.S01E02.mkv"); path != want {
		t.Errorf("path = %s, want %s", path, want)
	}
	assertChoice(t, report, files, 1, cinemav1.FileChoiceReason_FILE_CHOICE_REASON_SOURCE_INDEX)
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
	for _, i := range []int{0, 2} {
		written := writtenBytes(t, held.Path(held.Files()[i]), files[i].Data)
		if written > 2*testPieceLength {
			t.Errorf("%s got %d of its bytes, want at most the shared pieces", files[i].Path, written)
		}
	}
}

func TestTorrentFetchesTheChosenFilesSubtitles(t *testing.T) {
	files := []seedtest.File{
		{Path: "Show.S01E01.mkv", Data: randomBytes(200_001)},
		{Path: "Show.S01E01.en.srt", Data: []byte("1\n00:00:00,000 --> 00:00:01,000\nOne\n")},
		{Path: "Show.S01E02.mkv", Data: randomBytes(200_003)},
		{Path: "Show.S01E02.en.srt", Data: []byte("1\n00:00:00,000 --> 00:00:01,000\nTwo\n")},
	}
	seed := seedtest.Start(t, files, seedtest.Options{Name: "Show S01", PieceLength: testPieceLength})
	dir := t.TempDir()
	index := uint32(2)
	if _, err := leecher(t).Fetch(context.Background(), torrentTask(seed.InfoHash, &index, seed.Tracker), dir, &fakeSpace{}, noProgress); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(dir, constants.SidecarDirName, "0", "Show.S01E02.en.srt"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, files[3].Data) {
		t.Errorf("subtitle = %q, want the episode's own", got)
	}
	if entries, _ := os.ReadDir(filepath.Join(dir, constants.SidecarDirName)); len(entries) != 1 {
		t.Errorf("linked %d subtitle files, want only the chosen episode's", len(entries))
	}
}

func TestTorrentWithoutIndexPicksTheLargestVideo(t *testing.T) {
	files := []seedtest.File{
		{Path: "extras.iso", Data: randomBytes(300_000)},
		{Path: "movie.mkv", Data: randomBytes(200_000)},
		{Path: "sample.mkv", Data: randomBytes(20_000)},
	}
	seed := seedtest.Start(t, files, seedtest.Options{Name: "Movie", PieceLength: testPieceLength})
	report := &choiceRecorder{}
	path, err := leecher(t).Fetch(context.Background(), torrentTask(seed.InfoHash, nil, seed.Tracker), t.TempDir(), &fakeSpace{}, report)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(path) != "movie.mkv" {
		t.Errorf("picked %s, want movie.mkv", path)
	}
	assertChoice(t, report, files, 1, cinemav1.FileChoiceReason_FILE_CHOICE_REASON_LARGEST_VIDEO)
}

// assertChoice checks the fetch reported one file choice listing the seeded files in order.
func assertChoice(t *testing.T, report *choiceRecorder, files []seedtest.File, chosen uint32, reason cinemav1.FileChoiceReason) {
	t.Helper()
	if len(report.choices) != 1 {
		t.Fatalf("reported %d file choices, want 1", len(report.choices))
	}
	c := report.choices[0]
	if c.GetChosenIndex() != chosen || c.GetReason() != reason {
		t.Errorf("chose %d for %s, want %d for %s", c.GetChosenIndex(), c.GetReason(), chosen, reason)
	}
	if len(c.GetFiles()) != len(files) {
		t.Fatalf("listed %d files, want %d", len(c.GetFiles()), len(files))
	}
	for i, f := range c.GetFiles() {
		if f.GetIndex() != uint32(i) || f.GetPath() != files[i].Path || f.GetSizeBytes() != uint64(len(files[i].Data)) {
			t.Errorf("file %d = %d %q %d bytes, want %q %d bytes", i, f.GetIndex(), f.GetPath(), f.GetSizeBytes(), files[i].Path, len(files[i].Data))
		}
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

// pack seeds a slow two-episode pack, so both downloads are still running when the test acts.
func pack(t *testing.T) (*seedtest.Seed, []seedtest.File) {
	files := []seedtest.File{{Path: "e1.mkv", Data: randomBytes(1 << 20)}, {Path: "e2.mkv", Data: randomBytes(1 << 20)}}
	return seedtest.Start(t, files, seedtest.Options{Name: "Pack", PieceLength: testPieceLength, UploadBytesPerSecond: 1 << 20}), files
}

type result struct {
	path string
	err  error
}

func fetchAsync(ctx context.Context, f Torrent, seed *seedtest.Seed, index uint32, dir string, started chan<- struct{}) <-chan result {
	out := make(chan result, 1)
	var once sync.Once
	progress := progressFunc(func(done, _ uint64) {
		if done > 0 && started != nil {
			once.Do(func() { started <- struct{}{} })
		}
	})
	go func() {
		path, err := f.Fetch(ctx, torrentTask(seed.InfoHash, &index, seed.Tracker), dir, &fakeSpace{}, progress)
		out <- result{path, err}
	}()
	return out
}

func sharedDir(f Torrent, seed *seedtest.Seed) string {
	return filepath.Join(f.Client.Dir(), constants.TorrentsDirName, seed.InfoHash)
}

func TestTwoJobsShareOneTorrent(t *testing.T) {
	seed, files := pack(t)
	f := leecher(t)
	a := fetchAsync(context.Background(), f, seed, 0, t.TempDir(), nil)
	b := fetchAsync(context.Background(), f, seed, 1, t.TempDir(), nil)
	for i, ch := range []<-chan result{a, b} {
		r := <-ch
		if r.err != nil {
			t.Fatalf("job %d: %v", i, r.err)
		}
		got, err := os.ReadFile(r.path)
		if err != nil || !bytes.Equal(got, files[i].Data) {
			t.Errorf("job %d got the wrong file (%v)", i, err)
		}
	}
	if _, err := os.Stat(sharedDir(f, seed)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("shared torrent folder still there after both jobs ended: %v", err)
	}
}

func TestCancellingOneJobLeavesTheOtherRunning(t *testing.T) {
	seed, files := pack(t)
	f := leecher(t)
	ctx, cancel := context.WithCancel(context.Background())
	started := make(chan struct{}, 2)
	a := fetchAsync(ctx, f, seed, 0, t.TempDir(), started)
	b := fetchAsync(context.Background(), f, seed, 1, t.TempDir(), started)
	<-started
	<-started

	cancel()
	if r := <-a; !errors.Is(r.err, context.Canceled) {
		t.Fatalf("cancelled job err = %v", r.err)
	}
	if _, err := os.Stat(sharedDir(f, seed)); err != nil {
		t.Errorf("shared torrent folder gone while a job still uses it: %v", err)
	}
	r := <-b
	if r.err != nil {
		t.Fatalf("other job failed after the cancel: %v", r.err)
	}
	if got, _ := os.ReadFile(r.path); !bytes.Equal(got, files[1].Data) {
		t.Error("other job got the wrong file")
	}
	if _, err := os.Stat(sharedDir(f, seed)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("shared torrent folder still there after the last job: %v", err)
	}
}

func TestFileWaitingBehindASiblingIsNotStalled(t *testing.T) {
	// The sibling's file downloads for 300 ms while this file gets nothing, then this file
	// downloads. The stall window is shorter than the wait, so counting only this file's
	// bytes would fail it.
	start := time.Now()
	phase := func() time.Duration { return time.Since(start) }
	c := counters{
		file: func() int64 {
			if p := phase(); p > 300*time.Millisecond {
				return int64(p / time.Millisecond)
			}
			return 0
		},
		torrent:  func() int64 { return int64(phase() / time.Millisecond) },
		complete: func() bool { return phase() > 500*time.Millisecond },
	}
	f := Torrent{PollInterval: 5 * time.Millisecond}
	var reports int
	err := f.wait(context.Background(), c, 1000, 100*time.Millisecond, progressFunc(func(uint64, uint64) { reports++ }))
	if err != nil {
		t.Fatalf("waiting file failed: %v", err)
	}
	if reports == 0 {
		t.Error("no progress reported")
	}
}

func TestTorrentWriteErrorFailsWithoutStalling(t *testing.T) {
	full := &os.PathError{Op: "write", Path: "movie.mkv", Err: syscall.ENOSPC}
	c := counters{
		file:     func() int64 { return 10 },
		torrent:  func() int64 { return 50 },
		complete: func() bool { return false },
		written:  func() error { return full },
	}
	f := Torrent{PollInterval: 5 * time.Millisecond}
	err := f.wait(context.Background(), c, 1000, time.Minute, noProgress)
	if !errors.Is(err, syscall.ENOSPC) || errors.Is(err, errStalled) {
		t.Errorf("err = %v, want the disk-full write error", err)
	}
}

func TestTorrentWithNoNewBytesAnywhereStalls(t *testing.T) {
	c := counters{
		file:     func() int64 { return 10 },
		torrent:  func() int64 { return 50 },
		complete: func() bool { return false },
	}
	f := Torrent{PollInterval: 5 * time.Millisecond}
	if err := f.wait(context.Background(), c, 1000, 50*time.Millisecond, noProgress); !errors.Is(err, errStalled) {
		t.Errorf("err = %v, want a stall", err)
	}
}
