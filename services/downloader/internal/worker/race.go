package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"sync"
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
	// src and err are set when the fetch returns, before done closes.
	src string
	err error

	mu         sync.Mutex
	downloaded uint64
	total      uint64
	// lease receives this racer's progress once it wins.
	lease *lease
}

func (r *racer) setProgress(downloaded, total uint64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.downloaded = downloaded
	if total > 0 {
		r.total = total
	}
	if r.lease != nil {
		r.lease.setProgress(downloaded, total)
	}
}

func (r *racer) bytes() uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.downloaded
}

// win sends this racer's progress to the job's lease from now on.
func (r *racer) win(l *lease) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lease = l
	l.setProgress(r.downloaded, r.total)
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
	for _, c := range task.GetRace() {
		r, err := w.startRacer(ctx, task, c, dir)
		if err != nil {
			stopAll(err, nil)
			return nil, err
		}
		racers = append(racers, r)
	}

	winner, err := w.pickWinner(ctx, task.GetJobId(), racers)
	if winner == nil {
		stopAll(err, nil)
		return nil, err
	}
	stopAll(errLostRace, winner)
	defer winner.space.Close()
	log.Info("race won", "candidate", winner.index, "bytes", winner.bytes(), "location", describe(winner.task.GetLocation()))
	winner.win(lease)

	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	res, err := w.api.ReportRaceWinner(rpcCtx, &cinemav1.ReportRaceWinnerRequest{
		JobId: task.GetJobId(), LeaseToken: lease.token(), CandidateIndex: winner.index,
	})
	cancel()
	if err != nil {
		winner.cancel(err)
		<-winner.done
		return nil, fmt.Errorf("report race winner: %w", err)
	}
	lease.renewed(res.GetLeaseExpiresAt().AsTime())
	w.promote(task, winner.dir)

	<-winner.done
	if winner.err != nil {
		return nil, winner.err
	}
	if err := waitReady(ctx, ready); err != nil {
		return nil, err
	}
	return w.store(ctx, winner.task, dir, winner.dir, winner.src, winner.space, lease, log)
}

// startRacer starts fetching one raced candidate into its own folder.
func (w *Worker) startRacer(ctx context.Context, task *cinemav1.DownloadTask, c *cinemav1.RaceCandidate, dir string) (*racer, error) {
	r := &racer{
		index: c.GetCandidateIndex(),
		task: &cinemav1.DownloadTask{
			JobId: task.GetJobId(), LeaseToken: task.GetLeaseToken(), LeaseExpiresAt: task.GetLeaseExpiresAt(),
			Target: task.GetTarget(), Location: c.GetLocation(), SizeBytes: c.SizeBytes, Mode: task.GetMode(),
		},
		dir:   filepath.Join(dir, constants.RaceDirPrefix+strconv.FormatUint(uint64(c.GetCandidateIndex()), 10)),
		space: w.disk.Space(),
		done:  make(chan struct{}),
	}
	if err := os.MkdirAll(r.dir, constants.JobDirPerm); err != nil {
		r.space.Close()
		return nil, err
	}
	fetchCtx, cancel := context.WithCancelCause(ctx)
	r.cancel = cancel
	go func() {
		defer close(r.done)
		r.src, r.err = w.fetch(fetchCtx, r.task, r.dir, r.space, r.setProgress)
	}()
	return r, nil
}

// pickWinner waits out the race and returns the racer to keep: the first to finish its whole
// file, or the first whose head and tail are ready to serve on the relay, else the one with
// the most bytes when the race window ends (ties going to the better-ranked candidate). It
// returns no racer when none fetched a byte or ctx ended.
func (w *Worker) pickWinner(ctx context.Context, jobID string, racers []*racer) (*racer, error) {
	timer := time.NewTimer(w.cfg.RaceWindow)
	defer timer.Stop()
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
wait:
	for finished < len(racers) {
		select {
		case r := <-ended:
			finished++
			if r.err == nil {
				return r, nil
			}
			errs = append(errs, fmt.Errorf("candidate %d: %w", r.index, r.err))
		case <-readyCh:
			if best := w.bestReadyRacer(jobID, racers); best != nil {
				return best, nil
			}
		case <-timer.C:
			break wait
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
