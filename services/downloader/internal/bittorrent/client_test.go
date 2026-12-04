package bittorrent

import (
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
