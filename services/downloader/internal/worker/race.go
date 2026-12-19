package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
)

var (
	errLostRace = errors.New("another candidate was faster")
	errNoBytes  = errors.New("no raced candidate fetched any bytes")
)

// racer is one candidate of a Play now race, fetching into its own folder with its own space.
type racer struct {
	index  uint32
	task   *cinemav1.DownloadTask
	dir    string
	space  *tempdisk.Space
	cancel context.CancelCauseFunc
	done   chan struct{}
	// waiting is true while the fetch waits for temp disk space.
	waiting atomic.Bool
	// src and err are set when the fetch returns, before done closes.
	src string
	err error

	mu         sync.Mutex
	downloaded uint64
	total      uint64
	// started is when the race began, firstByte when this racer's first data arrived, and
	// ended when its fetch returned, each zero until it happens.
	started   time.Time
	firstByte time.Time
	ended     time.Time
	choice    *cinemav1.TorrentFileChoice
	swarm     func() *cinemav1.TorrentSwarm
	// lease receives this racer's progress once it wins.
	lease *lease
}

// Progress matches fetch.Reporter.
func (r *racer) Progress(downloaded, total uint64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.downloaded = downloaded
	if total > 0 {
		r.total = total
	}
	if downloaded > 0 && r.firstByte.IsZero() {
		r.firstByte = time.Now()
	}
	if r.lease != nil {
		r.lease.Progress(downloaded, total)
	}
}

// FileChosen matches fetch.Reporter. The choice reaches the job's lease only if this racer wins.
func (r *racer) FileChosen(choice *cinemav1.TorrentFileChoice) {
	r.mu.Lock()
	defer r.mu.Unlock()
	choice.CandidateIndex = r.index
	r.choice = choice
	if r.lease != nil {
		r.lease.FileChosen(choice)
	}
}

// Swarm matches fetch.Reporter. The reader reaches the job's lease only if this racer wins.
func (r *racer) Swarm(read func() *cinemav1.TorrentSwarm) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.swarm = read
	if r.lease != nil {
		r.lease.Swarm(read)
	}
}

func (r *racer) bytes() uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.downloaded
}

// win sends this racer's progress, file choice, and swarm to the job's lease from now on, and
// starts the job's live stats.
func (r *racer) win(l *lease) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lease = l
	l.startLive(r.firstByte, r.swarm)
	l.Progress(r.downloaded, r.total)
	if r.choice != nil {
		l.FileChosen(r.choice)
	}
}

// stats reports how the racer did from the race start until it ended or until at.
func (r *racer) stats(at time.Time) *cinemav1.RacerStats {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := &cinemav1.RacerStats{CandidateIndex: r.index, DownloadedBytes: r.downloaded}
	if !r.firstByte.IsZero() {
		ms := uint32(min(r.firstByte.Sub(r.started).Milliseconds(), math.MaxUint32))
		s.FirstByteMs = &ms
	}
	end := at
	if !r.ended.IsZero() && r.ended.Before(at) {
		end = r.ended
		if r.err != nil {
			s.Error = r.err.Error()
		}
	}
	if elapsed := end.Sub(r.started).Seconds(); elapsed > 0 {
		s.BytesPerSecond = uint64(float64(r.downloaded) / elapsed)
	}
	return s
}

func (r *racer) finished() bool {
	select {
	case <-r.done:
		return true
	default:
		return false
	}
}

// stop cancels the racer's fetch, waits for it, and deletes its folder and space.
func (r *racer) stop(cause error) error {
	r.cancel(cause)
	<-r.done
	r.space.Close()
	return os.RemoveAll(r.dir)
}

// race fetches every raced candidate side by side for the race window, or until one finishes
// or all have failed. It keeps the one that fetched the most bytes, deletes the others, and
// reports the winner. The winner then fetches to the end and is stored like any candidate.
// Losers are not failed attempts; when none fetched a byte, the race itself fails.
func (w *Worker) race(ctx context.Context, task *cinemav1.DownloadTask, dir string, lease *lease, ready <-chan struct{}, log *slog.Logger) (*stored, error) {
	if err := os.RemoveAll(dir); err != nil {
		return nil, err
	}
	racers := make([]*racer, 0, len(task.GetRace()))
	stopAll := func(cause error, except *racer) {
		for _, r := range racers {
			if r == except {
				continue
			}
			if err := r.stop(cause); err != nil {
				log.Warn("could not delete a raced candidate's folder", "dir", r.dir, "err", err)
			}
		}
	}
	started := time.Now()
	for _, c := range task.GetRace() {
		r, err := w.startRacer(ctx, task, c, dir, started, log)
		if err != nil {
			stopAll(err, nil)
			return nil, err
		}
		racers = append(racers, r)
	}

	winner, err := w.pickWinner(ctx, task.GetJobId(), racers, lease)
	lease.waitingForDisk(false)
	if winner == nil {
		stopAll(err, nil)
		return nil, err
	}
	pickedAt := time.Now()
	stats := make([]*cinemav1.RacerStats, len(racers))
	for i, r := range racers {
		stats[i] = r.stats(pickedAt)
	}
	stopAll(errLostRace, winner)
	defer winner.space.Close()
	log.Info("race won", "candidate", winner.index, "bytes", winner.bytes(), "location", describe(winner.task.GetLocation()))
	winner.win(lease)

	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	res, err := w.api.ReportRaceWinner(rpcCtx, &cinemav1.ReportRaceWinnerRequest{
		JobId: task.GetJobId(), LeaseToken: lease.token(), CandidateIndex: winner.index, Racers: stats,
	})
	cancel()
	if err != nil {
		winner.cancel(err)
		<-winner.done
		lease.fetchEnded()
		return nil, fmt.Errorf("report race winner: %w", err)
	}
	lease.renewed(res.GetLeaseExpiresAt().AsTime())
	w.promote(task, winner.dir)

	<-winner.done
	lease.fetchEnded()
	if winner.err != nil {
		return nil, winner.err
	}
	if err := waitReady(ctx, ready); err != nil {
		return nil, err
	}
	return w.store(ctx, winner.task, dir, winner.dir, winner.src, winner.space, lease, log)
}

// startRacer starts fetching one raced candidate into its own folder.
func (w *Worker) startRacer(ctx context.Context, task *cinemav1.DownloadTask, c *cinemav1.RaceCandidate, dir string, started time.Time, log *slog.Logger) (*racer, error) {
	srcDir := filepath.Join(dir, constants.RaceDirPrefix+strconv.FormatUint(uint64(c.GetCandidateIndex()), 10))
	r := &racer{
		index: c.GetCandidateIndex(),
		task: &cinemav1.DownloadTask{
			JobId: task.GetJobId(), LeaseToken: task.GetLeaseToken(), LeaseExpiresAt: task.GetLeaseExpiresAt(),
			Target: task.GetTarget(), Location: c.GetLocation(), SizeBytes: c.SizeBytes, Mode: task.GetMode(),
			AudioLanguage: task.GetAudioLanguage(), CheckAudio: task.GetCheckAudio(),
		},
		dir:     srcDir,
		space:   w.disk.Space(srcDir, log),
		done:    make(chan struct{}),
		started: started,
	}
	if err := os.MkdirAll(r.dir, constants.JobDirPerm); err != nil {
		r.space.Close()
		return nil, err
	}
	fetchCtx, cancel := context.WithCancelCause(ctx)
	r.cancel = cancel
	go func() {
		defer close(r.done)
		src, err := w.fetch(fetchCtx, r.task, r.dir, waitSpace{Space: r.space, onWait: r.waiting.Store}, countWritten{Reporter: r, space: r.space}, log.With("candidate", r.index))
		if err != nil {
			// A failed racer gives its space back now, so a sibling waiting for disk can start.
			r.space.Close()
		}
		r.mu.Lock()
		r.src, r.err, r.ended = src, err, time.Now()
		r.mu.Unlock()
	}()
	return r, nil
}

// pickWinner waits out the race and returns the racer to keep: the first to finish its whole
// file, or the first whose head and tail are ready to serve on the relay, else the one with
// the most bytes when the race window ends (ties going to the better-ranked candidate). Time
// spent waiting for temp disk space does not count: while no racer has bytes and one is still
// waiting, the race goes on, and the racers get a fresh window once none is waiting. The job
// shows waiting for disk while every racer still fetching waits for space. It returns no racer
// when none fetched a byte or ctx ended.
func (w *Worker) pickWinner(ctx context.Context, jobID string, racers []*racer, l *lease) (*racer, error) {
	timer := time.NewTimer(w.cfg.RaceWindow)
	defer timer.Stop()
	diskTick := time.NewTicker(w.cfg.CheckInterval)
	defer diskTick.Stop()
	var readyCh <-chan time.Time
	if w.cfg.Relay != nil {
		readyTick := time.NewTicker(constants.RelayPollInterval)
		defer readyTick.Stop()
		readyCh = readyTick.C
	}
	ended := make(chan *racer, len(racers))
	for _, r := range racers {
		go func() {
			<-r.done
			ended <- r
		}()
	}
	var errs []error
	finished := 0
	diskWait := false
wait:
	for finished < len(racers) {
		select {
		case r := <-ended:
			finished++
			if r.err == nil {
				return r, nil
			}
			errs = append(errs, fmt.Errorf("candidate %d: %w", r.index, r.err))
		case <-diskTick.C:
			l.waitingForDisk(anyRacer(racers, func(*racer) bool { return true }) &&
				!anyRacer(racers, func(r *racer) bool { return !r.waiting.Load() }))
		case <-readyCh:
			if best := w.bestReadyRacer(jobID, racers); best != nil {
				return best, nil
			}
		case <-timer.C:
			switch {
			case anyRacer(racers, func(r *racer) bool { return r.bytes() > 0 }):
				break wait
			case anyRacer(racers, func(r *racer) bool { return r.waiting.Load() }):
				diskWait = true
				timer.Reset(w.cfg.CheckInterval)
			case diskWait:
				diskWait = false
				timer.Reset(w.cfg.RaceWindow)
			default:
				break wait
			}
		case <-ctx.Done():
			return nil, context.Cause(ctx)
		}
	}
	var best *racer
	var bestBytes uint64
	for _, r := range racers {
		if r.finished() {
			if r.err == nil {
				return r, nil
			}
			continue
		}
		if b := r.bytes(); b > bestBytes || b == bestBytes && best != nil && r.index < best.index {
			best, bestBytes = r, b
		}
	}
	if best == nil {
		return nil, errors.Join(append([]error{errNoBytes}, errs...)...)
	}
	return best, nil
}

// anyRacer reports whether a racer still fetching matches ok.
func anyRacer(racers []*racer, ok func(*racer) bool) bool {
	for _, r := range racers {
		if !r.finished() && ok(r) {
			return true
		}
	}
	return false
}

// bestReadyRacer returns the ready raced candidate with the most downloaded bytes (ties going
// to the better-ranked candidate), or nil when none is ready yet.
func (w *Worker) bestReadyRacer(jobID string, racers []*racer) *racer {
	var best *racer
	var bestBytes uint64
	for _, r := range racers {
		if r.finished() || !w.cfg.Relay.CandidateReady(jobID, r.dir) {
			continue
		}
		if b := r.bytes(); best == nil || b > bestBytes || (b == bestBytes && r.index < best.index) {
			best, bestBytes = r, b
		}
	}
	return best
}
