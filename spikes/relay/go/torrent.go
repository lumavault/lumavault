package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"golang.org/x/time/rate"
)

// readahead is how far past the play position the reader asks for pieces.
// Set by the -readahead flag.
var readahead int64 = 16 << 20

type torrentClient struct {
	cl  *torrent.Client
	dir string
}

func newTorrentClient(dir string, limit int64, noWebseed bool) (*torrentClient, error) {
	cfg := torrent.NewDefaultClientConfig()
	cfg.DataDir = dir
	cfg.ListenPort = 0
	cfg.Seed = false
	cfg.DisableWebseeds = noWebseed
	if limit > 0 {
		cfg.DownloadRateLimiter = rate.NewLimiter(rate.Limit(limit), 256<<10)
	}
	cl, err := torrent.NewClient(cfg)
	if err != nil {
		return nil, err
	}
	return &torrentClient{cl: cl, dir: dir}, nil
}

func (c *torrentClient) open(ctx context.Context, src string) (source, error) {
	var t *torrent.Torrent
	var err error
	switch {
	case strings.HasPrefix(src, "magnet:"):
		t, err = c.cl.AddMagnet(src)
	case strings.HasPrefix(src, "http://"), strings.HasPrefix(src, "https://"):
		var mi *metainfo.MetaInfo
		mi, err = fetchMetainfo(ctx, src)
		if err == nil {
			t, err = c.cl.AddTorrent(mi)
		}
	default:
		t, err = c.cl.AddTorrentFromFile(src)
	}
	if err != nil {
		return nil, err
	}
	select {
	case <-t.GotInfo():
	case <-ctx.Done():
		t.Drop()
		return nil, fmt.Errorf("no metadata from peers: %w", ctx.Err())
	}
	var f *torrent.File
	for _, cand := range t.Files() {
		if isVideo(cand.Path()) && (f == nil || cand.Length() > f.Length()) {
			f = cand
		}
	}
	if f == nil {
		t.Drop()
		return nil, fmt.Errorf("no video file in torrent")
	}
	// Download the whole file at normal priority; readers raise the priority of
	// the pieces they are about to read.
	f.Download()
	ts := &torrentSource{t: t, f: f, dir: c.dir, last: time.Now()}
	return ts, nil
}

func fetchMetainfo(ctx context.Context, url string) (*metainfo.MetaInfo, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetch torrent: %s", res.Status)
	}
	return metainfo.Load(io.LimitReader(res.Body, 10<<20))
}

func isVideo(p string) bool {
	p = strings.ToLower(p)
	for _, ext := range []string{".mp4", ".m4v", ".mkv", ".webm", ".mov", ".avi"} {
		if strings.HasSuffix(p, ext) {
			return true
		}
	}
	return false
}

type torrentSource struct {
	t   *torrent.Torrent
	f   *torrent.File
	dir string

	mu       sync.Mutex
	last     time.Time
	lastDone int64
	rateBps  int64
}

func (s *torrentSource) Name() string { return s.f.DisplayPath() }
func (s *torrentSource) Size() int64  { return s.f.Length() }

func (s *torrentSource) NewReader(ctx context.Context) io.ReadSeekCloser {
	r := s.f.NewReader()
	r.SetContext(ctx)
	r.SetReadahead(readahead)
	return r
}

func (s *torrentSource) Status() status {
	done := s.f.BytesCompleted()
	s.mu.Lock()
	if dt := time.Since(s.last); dt > time.Second {
		s.rateBps = int64(float64(done-s.lastDone) / dt.Seconds())
		s.last, s.lastDone = time.Now(), done
	}
	r := s.rateBps
	s.mu.Unlock()

	// Piece states are for the file's pieces only, so ranges are file-relative
	// except for the first piece, which may start before the file. Good enough
	// for a progress bar.
	states := s.f.State()
	pieceLen := s.t.Info().PieceLength
	have := make([]bool, len(states))
	for i, st := range states {
		have[i] = st.Complete
	}
	stats := s.t.Stats()
	return status{
		Kind:       "torrent",
		Name:       s.Name(),
		Size:       s.Size(),
		Downloaded: done,
		RateBps:    r,
		Peers:      stats.ActivePeers,
		Have:       coalesce(have, pieceLen, s.Size()),
		Dir:        s.dir,
	}
}

func (s *torrentSource) Close() {
	s.t.Drop()
	os.RemoveAll(s.dir)
}
