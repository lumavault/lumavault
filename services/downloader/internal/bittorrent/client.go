// Package bittorrent runs the downloader's one BitTorrent client, shared by every job. It only
// downloads: it never uploads to peers, during or after a download. Tracker and web seed
// addresses go through the same private-address guard as HTTPS links; peers do not.
package bittorrent

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	g "github.com/anacrolix/generics"
	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
)

// Sample clips shipped with releases, the same pattern as SAMPLE_RE in
// apps/cinema/ingest/src/constants.ts.
var samplePattern = regexp.MustCompile(`(?i)(?:^|[\s._\-\[(])sample(?:$|[\s._\-\])])`)

// Config sets up the client.
type Config struct {
	// Port is the peer listen port. 0 lets the OS pick one.
	Port int
	// Dir is the downloader's temp folder. Open torrents keep their files in a subfolder per
	// info hash, which the worker's startup sweep also clears.
	Dir string
	// Guard checks tracker and web seed addresses.
	Guard *netguard.Guard
	// NoDHT turns off the DHT, so tests stay offline.
	NoDHT bool
	Log   *slog.Logger
}

// Client is the shared BitTorrent client.
type Client struct {
	cl  *torrent.Client
	dir string
	mu  sync.Mutex
	// open holds every torrent some job is using. Jobs for files of the same torrent, such
	// as two episodes of one season pack, share its entry.
	open map[metainfo.Hash]*shared
	// activeAsap counts Play now fetches currently downloading. While positive, When ready
	// files are paused so Play now gets full BitTorrent bandwidth.
	activeAsap int
}

// shared is one open torrent and what its jobs want from it.
type shared struct {
	t     *torrent.Torrent
	dir   string
	users int
	// writeErr is the first error writing downloaded data to disk, such as a full disk.
	writeErr error
	// bgWanted and asapWanted count When ready and Play now jobs downloading each file.
	bgWanted   map[*torrent.File]int
	asapWanted map[*torrent.File]int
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
	return &Client{cl: cl, dir: cfg.Dir, open: map[metainfo.Hash]*shared{}}, nil
}

// Dir is the folder the client keeps open torrents under.
func (c *Client) Dir() string { return c.dir }

// Close stops the client and every torrent in it.
func (c *Client) Close() error {
	return errors.Join(c.cl.Close()...)
}

// Torrent is one job's use of a torrent. Drop it when the job is done with it.
type Torrent struct {
	*torrent.Torrent
	c          *Client
	s          *shared
	ih         metainfo.Hash
	files      []*torrent.File
	asap       bool
	asapActive bool
	once       sync.Once
}

// Add opens a torrent from its info hash and trackers, or joins it when another job already
// has it open. Its files live under the client folder until the last job drops it. Nothing
// downloads until a job asks for a file with Want or WantPlayNow.
func (c *Client) Add(infoHash string, trackers []string) (*Torrent, error) {
	var ih metainfo.Hash
	if err := ih.FromHexString(strings.TrimSpace(infoHash)); err != nil {
		return nil, fmt.Errorf("invalid info hash: %w", err)
	}
	c.mu.Lock()
	s, ok := c.open[ih]
	if !ok {
		dir := filepath.Join(c.dir, constants.TorrentsDirName, ih.HexString())
		t, _ := c.cl.AddTorrentOpt(torrent.AddTorrentOpts{
			InfoHash:           ih,
			Storage:            fileStorage(dir),
			DisallowDataUpload: true,
		})
		s = &shared{
			t:          t,
			dir:        dir,
			bgWanted:   map[*torrent.File]int{},
			asapWanted: map[*torrent.File]int{},
		}
		t.SetOnWriteChunkError(func(err error) { c.writeFailed(s, err) })
		c.open[ih] = s
	}
	s.users++
	c.mu.Unlock()

	var tiers [][]string
	for _, tr := range trackers {
		tiers = append(tiers, []string{tr})
	}
	s.t.AddTrackers(tiers)
	return &Torrent{Torrent: s.t, c: c, s: s, ih: ih}, nil
}

// writeFailed keeps the first write error for the torrent's jobs to fail with, and stops the
// download as the library's default handler would, until the last job drops the torrent.
func (c *Client) writeFailed(s *shared, err error) {
	c.mu.Lock()
	if s.writeErr == nil {
		s.writeErr = err
	}
	c.mu.Unlock()
	s.t.DisallowDataDownload()
}

// WriteErr returns the first error writing this torrent's data to disk, or nil. Once there is
// one, nothing more downloads.
func (t *Torrent) WriteErr() error {
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	return t.s.writeErr
}

// Want starts downloading files for a When ready job without changing any other file. While a
// Play now fetch is active, the files stay paused until Play now finishes. Call it once.
func (t *Torrent) Want(files ...*torrent.File) {
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	t.files = files
	for _, f := range files {
		t.s.bgWanted[f]++
		if t.c.activeAsap == 0 || t.s.asapWanted[f] > 0 {
			f.Download()
		}
	}
}

// RaiseStart puts the first n bytes of a When ready file ahead of the rest of the torrent, so
// its tracks can be read early.
func (t *Torrent) RaiseStart(f *torrent.File, n int64) {
	prioritizeRange(t.Torrent, f, 0, n, torrent.PiecePriorityHigh)
}

// StartComplete reports whether the first n bytes of f are on disk.
func (t *Torrent) StartComplete(f *torrent.File, n int64) bool {
	return rangeComplete(t.Torrent, f, 0, n)
}

// WantPlayNow starts downloading video and sidecars for a Play now job, pauses all When ready
// files across open torrents, and prioritizes the video's start and end pieces so probing and
// playback begin immediately. Call EndPlayNow when the fetch returns.
func (t *Torrent) WantPlayNow(video *torrent.File, sidecars ...*torrent.File) {
	files := append([]*torrent.File{video}, sidecars...)
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	t.asap = true
	t.asapActive = true
	t.files = files
	t.c.activeAsap++
	if t.c.activeAsap == 1 {
		t.c.pauseBackgroundLocked()
	}
	for _, f := range files {
		t.s.asapWanted[f]++
		if f != video {
			f.Download()
		}
	}
	head := min(constants.RelayServableBytes, video.Length())
	tail := min(constants.RelayServableTailBytes, video.Length())
	// The end goes right after the start, so the start, which the relay needs to serve
	// anything, gets the whole swarm first. Setting it first keeps a small file's start at Now
	// where the two overlap.
	prioritizeRange(t.Torrent, video, video.Length()-tail, tail, torrent.PiecePriorityHigh)
	prioritizeRange(t.Torrent, video, 0, head, torrent.PiecePriorityNow)
	// The rest of the video waits until its start and end are on disk, so on a slow swarm
	// every peer's request queue holds only the pieces the player needs first.
	go t.downloadRestWhenReady(video, head, tail)
}

// downloadRestWhenReady starts the rest of a Play now video once its start and end pieces
// are complete, unless the job has dropped it by then.
func (t *Torrent) downloadRestWhenReady(video *torrent.File, head, tail int64) {
	ticker := time.NewTicker(constants.PlayNowRestPollInterval)
	defer ticker.Stop()
	for !rangeComplete(t.Torrent, video, 0, head) || !rangeComplete(t.Torrent, video, video.Length()-tail, tail) {
		select {
		case <-ticker.C:
		case <-t.Closed():
			return
		}
	}
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	if t.s.asapWanted[video] > 0 {
		video.Download()
	}
}

// EndPlayNow releases this fetch's Play now bandwidth hold, resuming paused When ready files
// once no other Play now fetch is active. Safe to call more than once.
func (t *Torrent) EndPlayNow() {
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	t.endPlayNowLocked()
}

func (t *Torrent) endPlayNowLocked() {
	if !t.asapActive {
		return
	}
	t.asapActive = false
	t.c.activeAsap--
	if t.c.activeAsap == 0 {
		t.c.resumeBackgroundLocked()
	}
}

// Paused reports whether this When ready torrent is currently paused for an active Play now fetch.
func (t *Torrent) Paused() bool {
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	return !t.asap && t.c.activeAsap > 0
}

func (c *Client) pauseBackgroundLocked() {
	for _, s := range c.open {
		for f := range s.bgWanted {
			if s.asapWanted[f] == 0 {
				f.SetPriority(torrent.PiecePriorityNone)
			}
		}
	}
}

func (c *Client) resumeBackgroundLocked() {
	for _, s := range c.open {
		for f := range s.bgWanted {
			if s.asapWanted[f] == 0 {
				f.SetPriority(torrent.PiecePriorityNormal)
			}
		}
	}
}

// rangeComplete reports whether every piece under n bytes of f from off is complete.
func rangeComplete(t *torrent.Torrent, f *torrent.File, off, n int64) bool {
	if n <= 0 {
		return true
	}
	pieceLen := t.Info().PieceLength
	start := f.Offset() + off
	for i := start / pieceLen; i <= (start+n-1)/pieceLen; i++ {
		if !t.PieceState(int(i)).Complete {
			return false
		}
	}
	return true
}

func prioritizeRange(t *torrent.Torrent, f *torrent.File, off, n int64, prio torrent.PiecePriority) {
	if n <= 0 || f.Length() <= 0 {
		return
	}
	pieceLen := t.Info().PieceLength
	start := f.Offset() + off
	end := f.Offset() + min(off+n, f.Length()) - 1
	for i := start / pieceLen; i <= end/pieceLen; i++ {
		t.Piece(int(i)).SetPriority(prio)
	}
}

// Drop ends this job's use. Its file stops downloading unless another job wants it, and the
// torrent closes and its files are deleted once no job uses it.
func (t *Torrent) Drop() error {
	var err error
	t.once.Do(func() {
		t.c.mu.Lock()
		defer t.c.mu.Unlock()
		if t.asap {
			for _, f := range t.files {
				if t.s.asapWanted[f]--; t.s.asapWanted[f] == 0 {
					delete(t.s.asapWanted, f)
					if t.s.bgWanted[f] == 0 || t.c.activeAsap > 1 {
						f.SetPriority(torrent.PiecePriorityNone)
					} else {
						f.SetPriority(torrent.PiecePriorityNormal)
					}
				}
			}
			t.endPlayNowLocked()
		} else {
			for _, f := range t.files {
				if t.s.bgWanted[f]--; t.s.bgWanted[f] == 0 {
					delete(t.s.bgWanted, f)
					if t.s.asapWanted[f] == 0 {
						f.SetPriority(torrent.PiecePriorityNone)
					}
				}
			}
		}
		if t.s.users--; t.s.users > 0 {
			return
		}
		delete(t.c.open, t.ih)
		t.s.t.Drop()
		err = os.RemoveAll(t.s.dir)
		// Leaves the parent in place while another torrent still uses it.
		os.Remove(filepath.Dir(t.s.dir))
	})
	return err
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

// ListedFile is one file in a torrent's own file list.
type ListedFile struct {
	Path string
	Size int64
}

// Listing returns the torrent's files in the order the torrent lists them, the order file
// indexes count in, and chosen's position in that list. Call it once the torrent has its
// metadata.
func (t *Torrent) Listing(chosen *torrent.File) (files []ListedFile, chosenIndex uint32) {
	info := t.Info()
	if len(info.Files) == 0 {
		return []ListedFile{{Path: info.BestName(), Size: info.Length}}, 0
	}
	chosenInfo := chosen.FileInfo()
	want := chosenInfo.BestPath()
	files = make([]ListedFile, len(info.Files))
	for i := range info.Files {
		fi := &info.Files[i]
		path := fi.BestPath()
		files[i] = ListedFile{Path: strings.Join(path, "/"), Size: fi.Length}
		if slices.Equal(path, want) {
			chosenIndex = uint32(i)
		}
	}
	return files, chosenIndex
}

// Sidecars returns the loose subtitle files that belong to video, by the ingest tool's rule in
// apps/cinema/ingest/src/scan.ts: every subtitle file when the torrent has one video, otherwise
// those beside it named after it, such as Show.S01E02.en.srt beside Show.S01E02.mkv.
func (t *Torrent) Sidecars(video *torrent.File) []*torrent.File {
	files := t.Files()
	paths := make([]string, len(files))
	for i, f := range files {
		paths[i] = f.DisplayPath()
	}
	var out []*torrent.File
	for _, i := range sidecarIndexes(paths, slices.Index(files, video)) {
		out = append(out, files[i])
	}
	return out
}

// sidecarIndexes returns the indexes of the subtitle paths that belong to the video at paths[video].
func sidecarIndexes(paths []string, video int) []int {
	var videos, subs []int
	for i, path := range paths {
		switch {
		case isVideo(path) && !isSample(path):
			videos = append(videos, i)
		case slices.Contains(constants.SubtitleExtensions, strings.ToLower(filepath.Ext(path))):
			subs = append(subs, i)
		}
	}
	if len(videos) == 1 && videos[0] == video {
		return subs
	}
	dir, stem := splitStem(paths[video])
	return slices.DeleteFunc(subs, func(i int) bool {
		d, name := splitStem(paths[i])
		return d != dir || (name != stem && !strings.HasPrefix(name, stem+"."))
	})
}

// Swarm is the torrent's swarm as one job sees it. Pieces count only the job's file, while
// peer counts cover the whole torrent.
type Swarm struct {
	PiecesDone       int
	PiecesTotal      int
	ConnectedSeeders int
	ActivePeers      int
	KnownPeers       int
	// Shared is true while another job, or the relay, also holds the torrent open.
	Shared bool
}

// Swarm reads the swarm now. A nil file, before one is chosen, counts no pieces.
func (t *Torrent) Swarm(f *torrent.File) Swarm {
	st := t.Stats()
	s := Swarm{ConnectedSeeders: st.ConnectedSeeders, ActivePeers: st.ActivePeers, KnownPeers: st.TotalPeers}
	if f != nil {
		for _, p := range f.State() {
			s.PiecesTotal++
			if p.Complete {
				s.PiecesDone++
			}
		}
	}
	t.c.mu.Lock()
	s.Shared = t.s.users > 1
	t.c.mu.Unlock()
	return s
}

// Path is where a file of this torrent is written on disk.
func (t *Torrent) Path(f *torrent.File) string {
	fi := f.FileInfo()
	return filepath.Join(t.s.dir, filePath(storage.FilePathMakerOpts{Info: t.Info(), File: &fi}))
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

// isSample reports whether a video is a sample clip by its name or folder.
func isSample(path string) bool {
	dir, stem := splitStem(path)
	return samplePattern.MatchString(stem) || samplePattern.MatchString(filepath.Base(dir))
}

// splitStem returns a torrent path's folder and its file name without the extension.
func splitStem(path string) (string, string) {
	base := filepath.Base(path)
	return filepath.Dir(path), strings.TrimSuffix(base, filepath.Ext(base))
}
