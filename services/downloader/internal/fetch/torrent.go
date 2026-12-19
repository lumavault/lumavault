package fetch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/anacrolix/torrent"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/relay"
)

// Relay serves Play now and Wait for quality files to the player while they download. Offer hands it a file keyed
// by the fetch's folder, so the worker can pick which of a race's files it serves; Withdraw
// takes back a file whose fetch failed.
type Relay interface {
	Offer(jobID, key string, m relay.Media)
	Withdraw(jobID, key string, m relay.Media)
}

// Torrent fetches the chosen file of a BitTorrent candidate through the shared client.
type Torrent struct {
	Client *bittorrent.Client
	// Relay, when set, takes Play now and Wait for quality jobs' files as they start downloading
	// and owns them.
	Relay Relay
	// StallTimeout and PollInterval override the constants when set, for tests.
	StallTimeout time.Duration
	PollInterval time.Duration
}

// Fetch gets the torrent's metadata, reserves space for the chosen file and the subtitle files
// that belong to it, downloads only those, and links them into dir, subtitles under their own
// folder. Jobs for other files of the same torrent share it meanwhile. A Play now or Wait for
// quality job's file is also offered to the relay, keyed by dir, as soon as it starts
// downloading, so the relay owns the torrent and the source's disk space until it deletes it.
// Any other job with the audio check on reads its file's audio tracks once the start is on
// disk, and fails with relay.ErrWrongAudio when none is in the chosen language.
func (f Torrent) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space Space, report Reporter) (path string, err error) {
	loc := task.GetLocation().GetTorrent()
	stall := orDefault(f.StallTimeout, constants.TorrentStallTimeout)
	t, err := f.Client.Add(loc.GetInfoHash(), loc.GetTrackers())
	if err != nil {
		return "", err
	}
	var chosen atomic.Pointer[torrent.File]
	report.Swarm(func() *cinemav1.TorrentSwarm { return swarm(t.Swarm(chosen.Load())) })
	var offered *torrentMedia
	defer func() {
		switch {
		case offered == nil:
			t.Drop()
		case err != nil:
			f.Relay.Withdraw(task.GetJobId(), dir, offered)
		}
	}()

	select {
	case <-t.GotInfo():
	case <-ctx.Done():
		return "", context.Cause(ctx)
	case <-time.After(stall):
		return "", fmt.Errorf("%w: no metadata from peers in %s", errStalled, stall)
	}
	file, err := t.ChooseFile(loc.FileIndex)
	if err != nil {
		return "", err
	}
	if file.Length() <= 0 {
		return "", errors.New("chosen torrent file is empty")
	}
	chosen.Store(file)
	report.FileChosen(fileChoice(t, file, loc.FileIndex))
	sidecars := t.Sidecars(file)
	files := append([]*torrent.File{file}, sidecars...)
	size := sum(files, (*torrent.File).Length)
	// Pieces at each file's edges are also written into its neighbors, so reserve room for them.
	extra := min(int64(len(files))*constants.TorrentBoundaryPieces*t.Info().PieceLength, t.Length()-size)
	if err := space.Reserve(ctx, uint64(size+extra)); err != nil {
		return "", err
	}
	if relay.Serves(task.GetMode()) {
		t.WantPlayNow(file, sidecars...)
		defer t.EndPlayNow()
	} else {
		t.Want(files...)
	}
	if f.Relay != nil && relay.Serves(task.GetMode()) {
		offered = &torrentMedia{t: t, f: file, release: space.DetachSource()}
		f.Relay.Offer(task.GetJobId(), dir, offered)
	}
	// The relay checks the audio of the files it is offered when it probes them.
	var audioChecked <-chan struct{}
	if task.GetCheckAudio() && offered == nil {
		var stop context.CancelCauseFunc
		ctx, stop = context.WithCancelCause(ctx)
		audioChecked = f.checkAudio(ctx, stop, t, file, task.GetAudioLanguage())
		// The check ends before the deferred drop closes the torrent it reads.
		defer func() {
			stop(nil)
			<-audioChecked
		}()
	}
	if err := f.wait(ctx, counters{
		file:    func() int64 { return sum(files, (*torrent.File).BytesCompleted) },
		torrent: t.BytesCompleted,
		complete: func() bool {
			return !slices.ContainsFunc(files, func(w *torrent.File) bool { return !bittorrent.Complete(w) })
		},
		paused:  t.Paused,
		written: t.WriteErr,
	}, uint64(size), stall, report); err != nil {
		return "", err
	}
	if audioChecked != nil {
		// A file that finished before its check ran is not stored unchecked.
		<-audioChecked
		if err := context.Cause(ctx); err != nil {
			return "", err
		}
	}
	// A link outlives the shared copy, which is deleted once the last job drops the torrent,
	// and isolates this job's sidecar subtitles from sibling files in a pack.
	dst := filepath.Join(dir, filepath.Base(t.Path(file)))
	if err := os.Link(t.Path(file), dst); err != nil {
		return "", err
	}
	for i, s := range sidecars {
		subDir := filepath.Join(dir, constants.SidecarDirName, strconv.Itoa(i))
		if err := os.MkdirAll(subDir, constants.JobDirPerm); err != nil {
			return "", err
		}
		if err := os.Link(t.Path(s), filepath.Join(subDir, filepath.Base(t.Path(s)))); err != nil {
			return "", err
		}
	}
	return dst, nil
}

// checkAudio waits for the file's first pieces, raising them ahead of the rest unless a Play
// now fetch has paused the file, then reads its audio tracks from them. When none is in
// language it stops the fetch with relay.ErrWrongAudio. A start whose tracks cannot be read
// lets the fetch go on. The returned channel closes once the check ends.
func (f Torrent) checkAudio(ctx context.Context, stop context.CancelCauseFunc, t *bittorrent.Torrent, file *torrent.File, language string) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		head := min(constants.RelayServableBytes, file.Length())
		ticker := time.NewTicker(orDefault(f.PollInterval, constants.TorrentPollInterval))
		defer ticker.Stop()
		raised := false
		for !t.StartComplete(file, head) {
			if !raised && !t.Paused() {
				t.RaiseStart(file, head)
				raised = true
			}
			select {
			case <-ticker.C:
			case <-ctx.Done():
				return
			}
		}
		r := file.NewReader()
		defer r.Close()
		r.SetReadahead(0)
		r.SetContext(ctx)
		if err := relay.CheckAudio(ctx, io.LimitReader(r, head), language); errors.Is(err, relay.ErrWrongAudio) {
			stop(err)
		}
	}()
	return done
}

// fileChoice describes the torrent's files and the one taken, and why it was taken.
func fileChoice(t *bittorrent.Torrent, file *torrent.File, sourceIndex *uint32) *cinemav1.TorrentFileChoice {
	listed, chosen := t.Listing(file)
	files := make([]*cinemav1.TorrentFile, len(listed))
	for i, l := range listed {
		files[i] = &cinemav1.TorrentFile{Index: uint32(i), Path: l.Path, SizeBytes: uint64(l.Size)}
	}
	reason := cinemav1.FileChoiceReason_FILE_CHOICE_REASON_LARGEST_VIDEO
	if sourceIndex != nil {
		reason = cinemav1.FileChoiceReason_FILE_CHOICE_REASON_SOURCE_INDEX
	}
	return &cinemav1.TorrentFileChoice{Files: files, ChosenIndex: chosen, Reason: reason}
}

// swarm converts a job's view of a torrent's swarm to the wire.
func swarm(s bittorrent.Swarm) *cinemav1.TorrentSwarm {
	return &cinemav1.TorrentSwarm{
		PiecesDone: uint32(s.PiecesDone), PiecesTotal: uint32(s.PiecesTotal),
		ConnectedSeeders: uint32(s.ConnectedSeeders), ActivePeers: uint32(s.ActivePeers),
		KnownPeers: uint32(s.KnownPeers), PeersShared: s.Shared,
	}
}

func sum(files []*torrent.File, size func(*torrent.File) int64) int64 {
	var n int64
	for _, f := range files {
		n += size(f)
	}
	return n
}

// counters reads one job's download state: its file's bytes, the whole torrent's bytes,
// whether its file is complete, whether it is paused for a Play now fetch, and any error
// writing its data to disk.
type counters struct {
	file     func() int64
	torrent  func() int64
	complete func() bool
	paused   func() bool
	written  func() error
}

// wait polls until the job's file is complete. It fails only when the whole torrent gets no
// new bytes for stall: a file waiting while a sibling job's file in the same torrent downloads
// or while paused for a Play now fetch is queued, not stuck. Its lease keeps renewing
// meanwhile, since progress reports run on their own timer.
func (f Torrent) wait(ctx context.Context, c counters, total uint64, stall time.Duration, report Reporter) error {
	ticker := time.NewTicker(orDefault(f.PollInterval, constants.TorrentPollInterval))
	defer ticker.Stop()
	last, lastTorrent, lastChange := int64(-1), int64(-1), time.Now()
	for {
		done, torrentDone := c.file(), c.torrent()
		if done != last {
			report.Progress(uint64(done), total)
		}
		if done != last || torrentDone != lastTorrent || (c.paused != nil && c.paused()) {
			last, lastTorrent, lastChange = done, torrentDone, time.Now()
		}
		if c.complete() {
			return nil
		}
		// A failed write, such as a full disk, stops the download, so fail now rather than stall.
		if c.written != nil {
			if err := c.written(); err != nil {
				return fmt.Errorf("write torrent data: %w", err)
			}
		}
		if time.Since(lastChange) > stall {
			return fmt.Errorf("%w: no new bytes from peers in %s", errStalled, stall)
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
}

// orDefault returns override when set, else fallback.
func orDefault(override, fallback time.Duration) time.Duration {
	if override > 0 {
		return override
	}
	return fallback
}
