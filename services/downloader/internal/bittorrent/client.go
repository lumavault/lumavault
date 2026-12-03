// Package bittorrent runs the downloader's one BitTorrent client, shared by every job. It only
// downloads: it never uploads to peers, during or after a download. Tracker and web seed
// addresses go through the same private-address guard as HTTPS links; peers do not.
package bittorrent

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	g "github.com/anacrolix/generics"
	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
)

// Config sets up the client.
type Config struct {
	// Port is the peer listen port. 0 lets the OS pick one.
	Port int
	// Dir is a folder the client may use as its fallback storage. Every torrent stores its
	// files in the folder given to Add instead.
	Dir string
	// Guard checks tracker and web seed addresses.
	Guard *netguard.Guard
	// NoDHT turns off the DHT, so tests stay offline.
	NoDHT bool
	Log   *slog.Logger
}

// Client is the shared BitTorrent client.
type Client struct {
	cl *torrent.Client
	mu sync.Mutex
	// busy holds a channel per info hash in use, closed when its torrent is dropped. The
	// client holds each info hash once, so a second job for the same torrent waits its turn.
	busy map[metainfo.Hash]chan struct{}
}

// New starts the client and its listener.
func New(cfg Config) (*Client, error) {
	c := torrent.NewDefaultClientConfig()
	c.ListenPort = cfg.Port
	c.NoUpload = true
	c.Seed = false
	c.NoDefaultPortForwarding = true
	c.NoDHT = cfg.NoDHT
	c.TrackerDialContext = cfg.Guard.DialContext
	c.TrackerListenPacket = cfg.Guard.ListenPacket
	c.HTTPDialContext = cfg.Guard.DialContext
	c.HTTPProxy = nil
	c.WebTransport = cfg.Guard.Client(http.DefaultTransport.(*http.Transport)).Transport
	c.DataDir = cfg.Dir
	c.DefaultStorage = fileStorage(cfg.Dir)
	if cfg.Log != nil {
		c.Slogger = cfg.Log
	}
	cl, err := torrent.NewClient(c)
	if err != nil {
		return nil, err
	}
	return &Client{cl: cl, busy: map[metainfo.Hash]chan struct{}{}}, nil
}

// Close stops the client and every torrent in it.
func (c *Client) Close() error {
	return errors.Join(c.cl.Close()...)
}

// Torrent is one job's torrent. Drop it when the job is done with it.
type Torrent struct {
	*torrent.Torrent
	dir  string
	once sync.Once
	done func()
}

// Drop stops the torrent and lets the next job for the same info hash start. Its files stay
// on disk for the caller to delete.
func (t *Torrent) Drop() {
	t.once.Do(func() {
		t.Torrent.Drop()
		t.done()
	})
}

// Add starts a torrent from its info hash and trackers, storing its files under dir. It waits
// while another job holds the same torrent. Nothing downloads until a file is asked for.
func (c *Client) Add(ctx context.Context, infoHash string, trackers []string, dir string) (*Torrent, error) {
	var ih metainfo.Hash
	if err := ih.FromHexString(strings.TrimSpace(infoHash)); err != nil {
		return nil, fmt.Errorf("invalid info hash: %w", err)
	}
	release, err := c.hold(ctx, ih)
	if err != nil {
		return nil, err
	}
	t, _ := c.cl.AddTorrentOpt(torrent.AddTorrentOpts{
		InfoHash:           ih,
		Storage:            fileStorage(dir),
		DisallowDataUpload: true,
	})
	var tiers [][]string
	for _, tr := range trackers {
		tiers = append(tiers, []string{tr})
	}
	t.AddTrackers(tiers)
	return &Torrent{Torrent: t, dir: dir, done: release}, nil
}

func (c *Client) hold(ctx context.Context, ih metainfo.Hash) (func(), error) {
	for {
		c.mu.Lock()
		held, ok := c.busy[ih]
		if !ok {
			freed := make(chan struct{})
			c.busy[ih] = freed
			c.mu.Unlock()
			return func() {
				c.mu.Lock()
				delete(c.busy, ih)
				c.mu.Unlock()
				close(freed)
			}, nil
		}
		c.mu.Unlock()
		select {
		case <-held:
		case <-ctx.Done():
			return nil, context.Cause(ctx)
		}
	}
}

// ChooseFile returns the file at index in the torrent's file list, or the largest video file
// when index is nil. Call it once the torrent has its metadata.
func (t *Torrent) ChooseFile(index *uint32) (*torrent.File, error) {
	info := t.Info()
	files := t.Files()
	if index == nil {
		var best *torrent.File
		for _, f := range files {
			if isVideo(f.DisplayPath()) && (best == nil || f.Length() > best.Length()) {
				best = f
			}
		}
		if best == nil {
			return nil, errors.New("torrent has no video file")
		}
		return best, nil
	}
	i := int(*index)
	if len(info.Files) == 0 {
		if i != 0 {
			return nil, fmt.Errorf("file index %d is past the torrent's single file", i)
		}
		return files[0], nil
	}
	if i >= len(info.Files) {
		return nil, fmt.Errorf("file index %d is past the torrent's %d files", i, len(info.Files))
	}
	// Indexes count the files as the torrent lists them. Matching by path keeps that true for
	// hybrid torrents, whose file list the client sorts differently.
	want := info.Files[i].BestPath()
	for _, f := range files {
		if fi := f.FileInfo(); slices.Equal(fi.BestPath(), want) {
			return f, nil
		}
	}
	return nil, fmt.Errorf("file index %d not found in the torrent", i)
}

// Path is where a file of this torrent is written on disk.
func (t *Torrent) Path(f *torrent.File) string {
	fi := f.FileInfo()
	return filepath.Join(t.dir, filePath(storage.FilePathMakerOpts{Info: t.Info(), File: &fi}))
}

// Complete reports whether every piece of f is downloaded and checked.
func Complete(f *torrent.File) bool {
	for _, s := range f.State() {
		if !s.Complete {
			return false
		}
	}
	return true
}

// fileStorage writes a torrent's files straight under dir, with no part-file suffix and with
// piece state kept in memory, so a job's folder holds only the torrent's own files.
func fileStorage(dir string) storage.ClientImplCloser {
	return storage.NewFileOpts(storage.NewFileClientOpts{
		ClientBaseDir:   dir,
		FilePathMaker:   filePath,
		PieceCompletion: storage.NewMapPieceCompletion(),
		UsePartFiles:    g.Some(false),
	})
}

// filePath places a file at its torrent name joined with its path, as the library default does.
func filePath(opts storage.FilePathMakerOpts) string {
	var parts []string
	if name := opts.Info.BestName(); name != metainfo.NoName {
		parts = append(parts, name)
	}
	return filepath.Join(append(parts, opts.File.BestPath()...)...)
}

func isVideo(path string) bool {
	return slices.Contains(constants.VideoExtensions, strings.ToLower(filepath.Ext(path)))
}
