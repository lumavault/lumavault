package bittorrent

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
)

func TestPlayNowFetchesStartAndEndBeforeTheRest(t *testing.T) {
	const pieceLen = 256 << 10
	data := make([]byte, 16*pieceLen)
	for i := range data {
		data[i] = byte(i / 4096)
	}
	seed := seedtest.Start(t, []seedtest.File{{Path: "movie.mkv", Data: data}},
		seedtest.Options{PieceLength: pieceLen, UploadBytesPerSecond: 1 << 20})
	guard, err := netguard.New([]string{"127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	c, err := New(Config{Dir: t.TempDir(), Guard: guard, NoDHT: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	tor, err := c.Add(seed.InfoHash, []string{seed.Tracker})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { tor.Drop() })
	<-tor.GotInfo()
	video := tor.Files()[0]
	tor.WantPlayNow(video)
	defer tor.EndPlayNow()

	if p := video.Priority(); p != torrent.PiecePriorityNone {
		t.Fatalf("video priority %v before its start is on disk, want none", p)
	}
	deadline := time.Now().Add(30 * time.Second)
	headPieces := int(constants.RelayServableBytes / pieceLen)
	last := tor.NumPieces() - 1
	for !Complete(video) {
		middleDone := false
		for i := headPieces; i < last; i++ {
			middleDone = middleDone || tor.PieceState(i).Complete
		}
		if middleDone && (!rangeComplete(tor.Torrent, video, 0, constants.RelayServableBytes) || !tor.PieceState(last).Complete) {
			t.Fatal("a middle piece finished before the video's start and end")
		}
		if time.Now().After(deadline) {
			t.Fatalf("video never finished: %d of %d bytes", video.BytesCompleted(), video.Length())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestWriteErrorStopsTheTorrent(t *testing.T) {
	data := make([]byte, 4<<20)
	seed := seedtest.Start(t, []seedtest.File{{Path: "movie.mkv", Data: data}},
		seedtest.Options{PieceLength: 256 << 10})
	guard, err := netguard.New([]string{"127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	c, err := New(Config{Dir: dir, Guard: guard, NoDHT: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	// A folder the client cannot write to fails every chunk write, as a full disk would.
	locked := filepath.Join(dir, constants.TorrentsDirName, strings.ToLower(seed.InfoHash))
	if err := os.MkdirAll(locked, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(locked, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(locked, 0o700) })
	tor, err := c.Add(seed.InfoHash, []string{seed.Tracker})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { tor.Drop() })
	<-tor.GotInfo()
	tor.Want(tor.Files()[0])

	deadline := time.Now().Add(30 * time.Second)
	for tor.WriteErr() == nil {
		if time.Now().After(deadline) {
			t.Fatal("no write error after 30s")
		}
		time.Sleep(5 * time.Millisecond)
	}
	// The OS error stays in the chain, so a full disk still matches syscall.ENOSPC.
	var pathErr *fs.PathError
	if err := tor.WriteErr(); !errors.As(err, &pathErr) {
		t.Errorf("WriteErr = %v, want the file system error", err)
	}
}
