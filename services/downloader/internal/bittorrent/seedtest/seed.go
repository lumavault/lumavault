// Package seedtest seeds a small generated torrent on localhost, with a tracker that points
// at the seeder, so tests can download real torrents offline.
package seedtest

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/bencode"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"
	"golang.org/x/time/rate"
)

// File is one file in the generated torrent.
type File struct {
	Path string
	Data []byte
}

// Options shape the seeded torrent.
type Options struct {
	// Name is the torrent's name, which becomes its folder for multi-file torrents.
	Name string
	// PieceLength defaults to 16 KiB.
	PieceLength int64
	// UploadBytesPerSecond caps the seeder when set, to keep a download in flight.
	UploadBytesPerSecond int
	// PeerRates, when set, starts one seeder per entry instead of one, each capped at that many
	// bytes per second with a one-block burst, and lists them all on the tracker. It models a
	// slow swarm of uneven peers.
	PeerRates []int
	// Withhold lists pieces no seeder has until Release, so a download cannot finish before the
	// test lets it.
	Withhold []int
}

// Seed is a running seeder.
type Seed struct {
	InfoHash string
	// Tracker is an HTTP announce URL that lists only the seeder.
	Tracker string
	Info    *metainfo.Info

	releases []func()
}

// Release gives the seeders the withheld pieces.
func (s *Seed) Release() {
	for _, release := range s.releases {
		release()
	}
}

// Start writes files, builds a torrent of them, and seeds it until the test ends. One file
// makes a single-file torrent.
func Start(t testing.TB, files []File, opts Options) *Seed {
	t.Helper()
	if opts.PieceLength == 0 {
		opts.PieceLength = 16 << 10
	}
	base := t.TempDir()
	root := filepath.Join(base, opts.Name)
	if len(files) == 1 {
		root = filepath.Join(base, filepath.Base(files[0].Path))
		write(t, root, files[0].Data)
	} else {
		for _, f := range files {
			write(t, filepath.Join(root, f.Path), f.Data)
		}
	}
	info := metainfo.Info{PieceLength: opts.PieceLength}
	if err := info.BuildFromFilePath(root); err != nil {
		t.Fatal(err)
	}
	infoBytes, err := bencode.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	mi := &metainfo.MetaInfo{InfoBytes: infoBytes}

	rates := opts.PeerRates
	burst := int(opts.PieceLength)
	if len(rates) == 0 {
		rates = []int{opts.UploadBytesPerSecond}
	} else {
		burst = blockSize
	}
	var peers []map[string]any
	var releases []func()
	for _, r := range rates {
		port, release := seedOne(t, base, mi, r, burst, opts.Withhold)
		releases = append(releases, release)
		peers = append(peers, map[string]any{"ip": "127.0.0.1", "port": port})
	}

	tracker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		body, _ := bencode.Marshal(map[string]any{
			"interval": 60,
			"peers":    peers,
		})
		w.Write(body)
	}))
	t.Cleanup(tracker.Close)
	return &Seed{InfoHash: mi.HashInfoBytes().HexString(), Tracker: tracker.URL + "/announce", Info: &info, releases: releases}
}

// blockSize is the request size BitTorrent clients use, the smallest burst a capped seeder needs.
const blockSize = 16 << 10

// gatedCompletion reports the withheld pieces as missing while closed, so a seeder neither
// advertises nor uploads them.
type gatedCompletion struct {
	storage.PieceCompletion
	withheld []int
	closed   atomic.Bool
}

func (g *gatedCompletion) Get(key metainfo.PieceKey) (storage.Completion, error) {
	if g.closed.Load() && slices.Contains(g.withheld, key.Index) {
		return storage.Completion{Ok: true}, nil
	}
	return g.PieceCompletion.Get(key)
}

// seedOne starts a seeder for mi over the data in base, capped at bps bytes per second when
// bps is positive, and once it has verified its data returns its port and a function that
// gives it the withheld pieces.
func seedOne(t testing.TB, base string, mi *metainfo.MetaInfo, bps, burst int, withheld []int) (int, func()) {
	t.Helper()
	cfg := torrent.NewDefaultClientConfig()
	cfg.ListenPort = 0
	cfg.Seed = true
	cfg.NoDHT = true
	cfg.DisablePEX = true
	cfg.NoDefaultPortForwarding = true
	cfg.DataDir = base
	gate := &gatedCompletion{PieceCompletion: storage.NewMapPieceCompletion(), withheld: withheld}
	cfg.DefaultStorage = storage.NewFileOpts(storage.NewFileClientOpts{
		ClientBaseDir: base, PieceCompletion: gate,
	})
	if bps > 0 {
		cfg.UploadRateLimiter = rate.NewLimiter(rate.Limit(bps), burst)
	}
	cl, err := torrent.NewClient(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cl.Close() })
	tor, err := cl.AddTorrent(mi)
	if err != nil {
		t.Fatal(err)
	}
	tor.VerifyData()
	select {
	case <-tor.Complete().On():
	case <-time.After(30 * time.Second):
		t.Fatal("seeder never verified its data")
	}
	// Closed only now, since verifying waits for every piece.
	setClosed := func(closed bool) {
		gate.closed.Store(closed)
		for _, i := range withheld {
			tor.Piece(i).UpdateCompletion()
		}
	}
	setClosed(true)
	return cl.LocalPort(), func() { setClosed(false) }
}

func write(t testing.TB, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}
