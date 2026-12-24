package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// errUpgradeRefused marks a finish the API refused because of the files themselves.
var errUpgradeRefused = errors.New("the API refused the file")

// replacesFile reports whether a job's file replaces one that people may be watching, so it finishes
// only once its copies exist.
func replacesFile(task *cinemav1.DownloadTask) bool {
	switch task.GetKind() {
	case cinemav1.DownloadJobKind_DOWNLOAD_JOB_KIND_UPGRADE, cinemav1.DownloadJobKind_DOWNLOAD_JOB_KIND_REDOWNLOAD:
		return true
	}
	return false
}

// queueUpgrade moves an upgrade's converted files to the copy queue, whatever its budget, so the job
// can leave its slot. finish is the job's finish without object IDs.
func (w *Worker) queueUpgrade(task *cinemav1.DownloadTask, finish *cinemav1.FinishDownloadJobRequest, hls convert.HLS, length time.Duration, copies []queuedCopy, subs []convert.Subtitle, log *slog.Logger) (*copyEntry, error) {
	location, err := proto.Marshal(task.GetLocation())
	if err != nil {
		return nil, err
	}
	request, err := proto.Marshal(finish)
	if err != nil {
		return nil, err
	}
	up := &upgradeJob{Location: location, AudioLanguage: task.GetAudioLanguage(), Finish: request}
	others := savedFiles(hls)[1:]
	for _, t := range hls.Tracks {
		a := queuedAudio{File: filepath.Base(t.Path)}
		if t.FallbackPath != "" {
			a.Fallback = filepath.Base(t.FallbackPath)
		}
		up.Audio = append(up.Audio, a)
	}
	for _, s := range subs {
		others = append(others, s.Path)
		s.Path = filepath.Base(s.Path)
		up.Subtitles = append(up.Subtitles, s)
	}
	bytes := copyBytes(copies, length)
	for _, path := range append([]string{hls.VideoPath}, others...) {
		info, err := os.Stat(path)
		if err != nil {
			return nil, err
		}
		bytes += uint64(info.Size())
	}
	e := &copyEntry{
		JobID: task.GetJobId(), Name: finish.GetFilename(), QueuedAt: time.Now(), Bytes: bytes, Copies: copies,
		Upgrade: up, upgradeState: newUpgradeState(),
	}
	if _, err := w.copies.take(e, hls.VideoPath, others, w.disk); err != nil {
		return nil, err
	}
	log.Info("upgrade queued for its copies", "file", e.Name, "copies", len(copies), "hold_bytes", bytes)
	return e, nil
}

// runUpgradeCopies encodes the queued upgrades' copies, one title at a time, until ctx ends. The
// goroutine that holds a title's job does the rest.
func (w *Worker) runUpgradeCopies(ctx context.Context) {
	wait := backoff{min: w.cfg.RetryBackoff, max: w.cfg.RetryBackoffMax}
	for {
		e := w.copies.next(ctx, true)
		if e == nil {
			return
		}
		turn := w.copies.startTurn(ctx, e)
		if turn == nil {
			continue
		}
		log := w.log.With("job", e.JobID, "file", e.Name)
		var err error
		for err == nil && !e.encoded() {
			var failed error
			run := e.nextRun()
			if failed, err = w.encodeRun(turn, e, run, log); failed != nil {
				e.skip(lostCopies(run, failed), skipReason(failed), failed.Error(), log)
				w.saveEntry(e, log)
			}
		}
		stopped := turn.Err() != nil
		w.copies.endTurn(e, turn, err == nil)
		if err == nil || stopped {
			wait.succeeded()
			continue
		}
		delay := wait.failed()
		log.Warn("copies put back in the queue", "wait", delay, "err", err)
		if sleepUntil(ctx, time.Now().Add(delay)) != nil {
			return
		}
	}
}

// resumeUpgrade carries on with the files the copy queue kept for a job the API handed out again,
// and returns false when it has none that fit the task.
func (w *Worker) resumeUpgrade(ctx context.Context, wg *sync.WaitGroup, task *cinemav1.DownloadTask, l *lease, log *slog.Logger) bool {
	e := w.copies.upgrade(task.GetJobId())
	if e == nil {
		return false
	}
	if !replacesFile(task) || !e.madeFrom(task) {
		log.Info("the job wants another release now; dropping its queued files", "file", e.Name)
		e.hold.Lock()
		defer e.hold.Unlock()
		w.copies.drop(e)
		return false
	}
	log.Info("job carries on with the files in the copy queue", "file", e.Name)
	// The source was fetched under an earlier lease.
	_, total := l.progress()
	l.Progress(total, total)
	l.fetchEnded()
	wg.Go(func() { w.holdUpgrade(ctx, e, l, log) })
	return true
}

// holdUpgrade keeps a queued upgrade's job open under l, without a job slot, until it finishes or
// ends. When the lease is lost or the downloader stops, the files stay in the queue for when the API
// hands the job out again.
func (w *Worker) holdUpgrade(ctx context.Context, e *copyEntry, l *lease, log *slog.Logger) {
	jobCtx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	l.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_COPIES)
	go w.keepLease(jobCtx, stop, e.JobID, l, log)
	// An earlier lease on the job may still be letting go of the files.
	e.hold.Lock()
	defer e.hold.Unlock()
	if !w.copies.open(e, l) {
		w.release(ctx, constants.ShutdownBudget, e.JobID, l.token(), log)
		return
	}

	res, err := w.finishUpgrade(jobCtx, e, l, log)
	cause := context.Cause(jobCtx)
	switch {
	case err == nil:
		// The finished job's lease is gone, so stop renewing it before attaching subtitles.
		stop(nil)
		done := &stored{mediaFileID: res.GetMediaFileId()}
		if !res.GetDuplicate() {
			for _, s := range e.Upgrade.Subtitles {
				s.Path = e.path(s.Path)
				done.subtitles = append(done.subtitles, s)
			}
		}
		subCtx, stopSubs := withShutdownBudget(ctx, constants.ShutdownBudget)
		w.attachSubtitles(subCtx, done, log)
		stopSubs()
		w.copies.drop(e)
		log.Info("upgrade finished", "duplicate", res.GetDuplicate(), "subtitles", len(done.subtitles))
	case errors.Is(cause, errCancelled) && time.Now().Before(l.expiresAt()):
		w.copies.drop(e)
		log.Info("upgrade cancelled")
	case errors.Is(cause, errCancelled), errors.Is(cause, errLeaseLate):
		// The lease ran out in an outage, and the API queues the job again by itself.
		w.copies.park(e, constants.CopyMaxAge)
		log.Warn("upgrade lost its lease; keeping its files until the API hands the job out again")
	case ctx.Err() != nil:
		w.copies.park(e, constants.CopyMaxAge)
		w.release(ctx, constants.ShutdownBudget, e.JobID, l.token(), log)
	case errors.Is(err, errStorageWaitOver):
		w.copies.drop(e)
		log.Info("upgrade gave up waiting for storage")
	default:
		w.failUpgrade(ctx, e, l, err, log)
	}
}

// failUpgrade reports an upgrade that could not be stored and drops its files. The next candidate
// needs a job slot, so its job goes back to the queue.
func (w *Worker) failUpgrade(ctx context.Context, e *copyEntry, l *lease, cause error, log *slog.Logger) {
	kind := failRetry
	if errors.Is(cause, errUpgradeRefused) {
		kind = failRelease
	}
	log.Warn("upgrade failed", "err", cause, "kind", kind.wire())
	next, err := w.fail(ctx, e.JobID, l.token(), l.currentStep(), kind, cause)
	switch {
	case err != nil:
		log.Warn("could not report the failure; the lease will expire", "err", err)
	case next != nil:
		w.release(ctx, constants.RPCTimeout, e.JobID, next.GetLeaseToken(), log)
	}
	w.copies.drop(e)
}

// finishUpgrade waits for e's copies, for at most CopyMaxAge, then stores every file and finishes the
// job once. Nothing is uploaded before that, since the API refuses files stored long before the
// finish. An error that may pass is tried again until ctx ends or UpgradeSaveMaxTries is reached.
func (w *Worker) finishUpgrade(ctx context.Context, e *copyEntry, l *lease, log *slog.Logger) (*cinemav1.FinishDownloadJobResponse, error) {
	limit := time.NewTimer(time.Until(e.QueuedAt.Add(constants.CopyMaxAge)))
	defer limit.Stop()
	select {
	case <-e.made:
	case <-limit.C:
		w.copies.giveUp(e)
	case <-ctx.Done():
	}
	if ctx.Err() != nil {
		return nil, context.Cause(ctx)
	}
	if !e.encoded() {
		// No space is the reason that lets the backfill make them later.
		e.skipUnmade(cinemav1.CopySkipReason_COPY_SKIP_REASON_NO_SPACE, fmt.Sprintf("not made within %s", constants.CopyMaxAge), log)
		w.saveEntry(e, log)
	}
	e.release()
	w.copies.setState(e, copySaving)
	l.copiesMade()
	l.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_SAVING)

	s, err := w.newUpgradeSave(e, l)
	if err != nil {
		return nil, err
	}
	wait := backoff{min: w.cfg.RetryBackoff, max: w.cfg.RetryBackoffMax}
	for try := 1; ; try++ {
		res, err := w.saveUpgrade(ctx, s, l, log)
		switch {
		case err == nil:
			return res, nil
		case ctx.Err() != nil:
			return nil, context.Cause(ctx)
		case errors.Is(err, errStorageWaitOver), errors.Is(err, errUpgradeRefused), try >= constants.UpgradeSaveMaxTries:
			return nil, err
		}
		delay := wait.failed()
		log.Warn("could not finish the upgrade yet", "try", try, "wait", delay, "err", err)
		if err := sleepUntil(ctx, time.Now().Add(delay)); err != nil {
			return nil, err
		}
	}
}
