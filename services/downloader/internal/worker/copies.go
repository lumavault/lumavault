package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"slices"
	"time"

	"connectrpc.com/connect/v2"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
)

// copyRun makes one video's copies a chunk at a time, as convert.Copies does.
type copyRun interface {
	EncodeNext(ctx context.Context) error
	Done() bool
	Stats() convert.CopyStats
}

var toneMaps = map[cinemav1.ToneMap]convert.ToneMap{
	cinemav1.ToneMap_TONE_MAP_PQ_TO_SDR:  convert.ToneMapPQ,
	cinemav1.ToneMap_TONE_MAP_HLG_TO_SDR: convert.ToneMapHLG,
}

// ranges maps ffprobe's transfer names to a video's dynamic range. Any other is standard range.
var ranges = map[string]cinemav1.VideoRange{
	"smpte2084":    cinemav1.VideoRange_VIDEO_RANGE_PQ,
	"arib-std-b67": cinemav1.VideoRange_VIDEO_RANGE_HLG,
}

// planCopies asks the API which quality copies a converted video gets. A failed call only costs the
// copies, never the job.
func (w *Worker) planCopies(ctx context.Context, task *cinemav1.DownloadTask, hls convert.HLS, q convert.Quality, lease *lease, log *slog.Logger) []queuedCopy {
	video := &cinemav1.ProbedVideo{
		Width: uint32(q.DisplayWidth), Height: uint32(q.Height), Codec: videoCodecs[q.Codec],
		Range:   cinemav1.VideoRange_VIDEO_RANGE_SDR,
		Bitrate: uint64(float64(q.VideoBytes) * 8 / q.Duration.Seconds()),
	}
	if r, ok := ranges[q.Transfer]; ok {
		video.Range = r
	}
	if p := uint32(hls.DolbyVisionProfile); p > 0 {
		video.DolbyVisionProfile = &p
	}
	res, err := callWithRetry(ctx, "planning copies", w.cfg.FinishRetryDelays, log, func(ctx context.Context) (*cinemav1.PlanCopiesResponse, error) {
		return w.api.PlanCopies(ctx, &cinemav1.PlanCopiesRequest{JobId: task.GetJobId(), LeaseToken: lease.token(), Video: video})
	})
	if err != nil {
		log.Warn("could not plan the quality copies; the title gets none", "err", err)
		return nil
	}
	var copies []queuedCopy
	for _, c := range res.GetCopies() {
		copies = append(copies, queuedCopy{Kind: c.GetKind(), Copy: convert.Copy{
			Width: int(c.GetWidth()), Height: int(c.GetHeight()), HEVC: c.GetCodec() == cinemav1.VideoCodec_VIDEO_CODEC_HEVC,
			AverageBitrate: int64(c.GetAverageBitrate()), MaxBitrate: int64(c.GetMaxBitrate()),
			ToneMap: toneMaps[c.GetToneMap()],
		}})
	}
	return copies
}

// copyBytes is the most scratch space copies of a video of this length take.
func copyBytes(copies []queuedCopy, length time.Duration) uint64 {
	bytes := 0.0
	for _, c := range copies {
		bytes += float64(c.Copy.MaxBitrate) / 8 * length.Seconds()
	}
	return uint64(math.Ceil(bytes))
}

// largestRunBytes is the most scratch space any one run of copies takes.
func largestRunBytes(copies []queuedCopy, length time.Duration) uint64 {
	var most uint64
	for len(copies) > 0 {
		run := firstRun(copies)
		most = max(most, copyBytes(run, length))
		copies = copies[len(run):]
	}
	return most
}

// queueCopies moves the uploaded video of a job about to finish to the copy queue and names its
// copies in finish. It returns nil, and the title finishes without copies, when there are none to
// make or the queue has no room.
func (w *Worker) queueCopies(finish *cinemav1.FinishDownloadJobRequest, video string, q convert.Quality, copies []queuedCopy, log *slog.Logger) *copyEntry {
	if len(copies) == 0 {
		return nil
	}
	e := &copyEntry{
		JobID: finish.GetJobId(), LeaseToken: finish.GetLeaseToken(), Name: finish.GetFilename(),
		QueuedAt: time.Now(), Bytes: uint64(q.VideoBytes) + largestRunBytes(copies, q.Duration), Copies: copies,
	}
	ok, err := w.copies.take(e, video, nil, w.disk)
	switch {
	case err != nil:
		log.Warn("could not queue the quality copies; the title gets none", "err", err)
		return nil
	case !ok:
		log.Warn("the copy queue is full; the title gets no quality copies", "need_bytes", e.Bytes, "budget_bytes", w.copies.budget)
		return nil
	}
	for _, c := range copies {
		finish.PlannedCopies = append(finish.PlannedCopies, c.Kind)
	}
	log.Info("copies queued", "file", e.Name, "copies", len(copies), "hold_bytes", e.Bytes)
	return e
}

// runCopies makes and adds the queued new titles' copies, one title at a time, until ctx ends.
func (w *Worker) runCopies(ctx context.Context) {
	wait := backoff{min: w.cfg.RetryBackoff, max: w.cfg.RetryBackoffMax}
	for {
		e := w.copies.next(ctx, false)
		if e == nil {
			return
		}
		log := w.log.With("job", e.JobID, "file", e.Name)
		err := w.finishCopies(ctx, e, log)
		if ctx.Err() != nil {
			return
		}
		if err == nil {
			w.copies.remove(e)
			wait.succeeded()
			continue
		}
		if time.Since(e.QueuedAt) > constants.CopyMaxAge {
			log.Warn("dropping a title's copies, the API no longer waits for them", "err", err)
			w.copies.remove(e)
			continue
		}
		// An outage, not the title's fault, so the others get a turn before the next try.
		w.copies.moveBack(e)
		delay := wait.failed()
		log.Warn("copies put back in the queue", "wait", delay, "err", err)
		w.copies.rest(true)
		err = sleepUntil(ctx, time.Now().Add(delay))
		w.copies.rest(false)
		if err != nil {
			return
		}
	}
}

// finishCopies makes e's copies one ffmpeg run at a time, and uploads each run's and adds them to the
// title before the next. It returns nil once nothing is left to do for e, and an error when a later
// try may work.
func (w *Worker) finishCopies(ctx context.Context, e *copyEntry, log *slog.Logger) error {
	for len(e.Copies) > 0 {
		if e.encoded() {
			e.release()
		}
		c := e.Copies[0]
		if c.File == "" {
			run := e.nextRun()
			failed, err := w.encodeRun(ctx, e, run, log)
			if err != nil {
				return err
			}
			if failed != nil {
				lost := lostCopies(run, failed)
				for _, c := range lost {
					w.skipCopy(ctx, e, c.Kind, skipReason(failed), failed, log)
				}
				e.dropCopies(lost)
				w.saveEntry(e, log)
			}
			continue
		}
		w.copies.startSaving(e, nil)
		path := filepath.Join(e.dir, c.File)
		file := e.file(c.Kind)
		err := w.addCopy(ctx, e, file, path, log)
		if err != nil {
			w.copies.dropFile(e, c.Kind)
		}
		switch {
		case err == nil:
			log.Info("copy added", "kind", c.Kind.String())
			e.Stored = append(e.Stored, storedCopy{Kind: c.Kind, TookMs: file.status().GetStoredInMs()})
		case ctx.Err() != nil:
			return err
		case isNoSpace(err):
			w.skipCopy(ctx, e, c.Kind, cinemav1.CopySkipReason_COPY_SKIP_REASON_NO_SPACE, err, log)
		case connect.CodeOf(err) == connect.CodeFailedPrecondition, connect.CodeOf(err) == connect.CodeNotFound:
			// The file was removed or replaced, or an earlier try did add the copy and only its
			// reply was lost.
			log.Info("the title does not wait for this copy", "kind", c.Kind.String(), "err", err)
		case connect.CodeOf(err) == connect.CodeInvalidArgument:
			w.skipCopy(ctx, e, c.Kind, cinemav1.CopySkipReason_COPY_SKIP_REASON_FAILED, err, log)
		default:
			return err
		}
		e.Copies = e.Copies[1:]
		w.saveEntry(e, log)
		if err := os.Remove(path); err != nil {
			log.Warn("could not delete a stored copy", "err", err)
		}
	}
	return nil
}

// skipReason is what the API hears about copies that will not come because of err. Those that only
// lack a GPU stay wanted: no space is the reason that lets the backfill make them later.
func skipReason(err error) cinemav1.CopySkipReason {
	if errors.Is(err, convert.ErrNeedsGPU) {
		return cinemav1.CopySkipReason_COPY_SKIP_REASON_NO_SPACE
	}
	return cinemav1.CopySkipReason_COPY_SKIP_REASON_FAILED
}

// lostCopies are the copies of run that will not come because of err. One over its rate cap costs the
// title only itself, and the others are made again without it.
func lostCopies(run []queuedCopy, err error) []queuedCopy {
	var over *convert.OverCapError
	if errors.As(err, &over) {
		if i := slices.IndexFunc(run, func(c queuedCopy) bool { return c.Copy == over.Copy }); i >= 0 {
			return run[i : i+1]
		}
	}
	return run
}

// encodeRun encodes run, e's next copies, and counts the run. It returns failed when run cannot be
// made as it is, and err when a later try may work.
func (w *Worker) encodeRun(ctx context.Context, e *copyEntry, run []queuedCopy, log *slog.Logger) (failed, err error) {
	// Counted before the encode, so a run that never comes back stays counted. Any end this
	// process sees, a clean stop included, takes it off again.
	e.Runs++
	w.copies.setState(e, copyWaiting)
	w.saveEntry(e, log)
	err = w.encodeCopies(ctx, e, run, log)
	e.Runs--
	// A full scratch disk is the machine's fault, and the other titles may be the ones to free it.
	again := err != nil && (ctx.Err() != nil || diskFull(err))
	if !again {
		// The next copies have their own tries.
		e.Errors = 0
	}
	w.saveEntry(e, log)
	if err == nil || again {
		return nil, err
	}
	log.Error("quality copies failed", "err", err)
	// What the run made is deleted next, so it has no progress to show anymore.
	w.copies.setState(e, copyWaiting)
	// The space held is only enough for one run's files.
	for _, c := range run {
		path := filepath.Join(e.dir, convert.CopyFileName(c.Copy))
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			log.Warn("could not delete a failed copy", "err", err)
		}
	}
	return err, nil
}

// encodeCopies makes the copies of queued, which is part of e.Copies, together. After an ffmpeg error
// it tries the same chunk again until e has used its tries up, and returns the last error. A full
// scratch disk ends the run without using up a try, and a GPU that cannot make the copies ends it at
// once. Each run begins at the start of the film, writing over what the one before left.
func (w *Worker) encodeCopies(ctx context.Context, e *copyEntry, queued []queuedCopy, log *slog.Logger) error {
	copies := make([]convert.Copy, len(queued))
	for i, c := range queued {
		copies[i] = c.Copy
	}
	priority := convert.PriorityNewCopy
	if e.Upgrade != nil {
		priority = convert.PriorityOtherCopy
	}
	var run copyRun
	ctx = convert.WithStages(convert.WithPriority(ctx, priority), func(convert.Stage) {
		w.copies.progress(e, copyEncoding, run.Stats())
	})
	for run == nil || !run.Done() {
		var err error
		if run == nil {
			run, err = w.startCopies(ctx, e.videoPath(), e.dir, copies)
		} else if err = w.copies.waitTurn(ctx, e); err == nil {
			err = run.EncodeNext(ctx)
			after := copyWaiting
			if run.Done() {
				// Flushing the files to disk is still work on them, not a wait.
				after = copyEncoding
			}
			w.copies.progress(e, after, run.Stats())
		}
		switch {
		case ctx.Err() != nil:
			return context.Cause(ctx)
		case diskFull(err), errors.Is(err, convert.ErrNeedsGPU):
			return err
		case err != nil:
			e.Errors++
			w.saveEntry(e, log)
			log.Warn("encoding copies failed", "errors", e.Errors, "err", err)
			if e.Errors >= constants.CopyMaxErrors {
				return err
			}
		default:
			logCopyStats(log, "copies progress", run.Stats())
		}
	}
	s := run.Stats()
	logCopyStats(log, "copies encoded", s)
	for i := range queued {
		c := &queued[i]
		c.File = convert.CopyFileName(c.Copy)
		// The entry says these files are whole, so they must be on disk before it does.
		if err := syncFile(filepath.Join(e.dir, c.File)); err != nil {
			log.Warn("could not flush a copy to disk", "err", err)
		}
		log.Info("copy encoded", "kind", c.Kind.String(), "encoder", s.Encoder, "peak_bps", s.Peaks[i], "cap_bps", c.Copy.MaxBitrate)
	}
	return nil
}

// logCopyStats logs how far a title's copies are and how fast they are made, where a speed of 1 is
// one minute of film a minute.
func logCopyStats(log *slog.Logger, msg string, s convert.CopyStats) {
	speed := 0.0
	if s.Took > 0 {
		speed = math.Round(100*s.Done.Seconds()/s.Took.Seconds()) / 100
	}
	log.Info(msg, "done", s.Done.Round(time.Second).String(), "length", s.Length.Round(time.Second).String(),
		"encoder", s.Encoder, "speed", speed, "started_over", s.StartedOver)
}

// addCopy uploads one encoded copy, counting its progress in file, and adds it to the file its job
// stored.
func (w *Worker) addCopy(ctx context.Context, e *copyEntry, file *fileSave, path string, log *slog.Logger) error {
	kind := file.kind
	file.start(cinemav1.SavingPhase_SAVING_PHASE_HASHING)
	plan, err := upload.PlanFile(path, file.add)
	if err != nil {
		return err
	}
	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	prepared, err := w.api.PrepareDownloadUpload(rpcCtx, &cinemav1.PrepareDownloadUploadRequest{
		JobId: e.JobID, LeaseToken: e.LeaseToken, SizeBytes: uint64(plan.SizeBytes), ManifestHash: plan.ManifestHash(), CopyKind: kind,
	})
	cancel()
	if err != nil {
		return err
	}
	file.start(cinemav1.SavingPhase_SAVING_PHASE_UPLOADING)
	objectID, err := w.uploader.Upload(upload.WithProgress(ctx, file.add), path, plan, prepared.GetUploadTicket())
	if err != nil && !errors.Is(err, upload.ErrNoSpace) {
		// Drops the Gateway's code, which would read as the API saying the title wants no copy.
		return fmt.Errorf("upload the copy: %v", err)
	}
	if err != nil {
		return err
	}
	file.finish()
	_, err = callWithRetry(ctx, "adding a copy", w.cfg.FinishRetryDelays, log, func(ctx context.Context) (*cinemav1.AddCopyResponse, error) {
		return w.api.AddCopy(ctx, &cinemav1.AddCopyRequest{JobId: e.JobID, LeaseToken: e.LeaseToken, Kind: kind, ObjectId: objectID})
	})
	return err
}

// skipCopy tells the API that a planned copy will not come. A call that fails is only logged,
// since the API stops waiting by itself.
func (w *Worker) skipCopy(ctx context.Context, e *copyEntry, kind cinemav1.CopyKind, reason cinemav1.CopySkipReason, cause error, log *slog.Logger) {
	log.Warn("copy skipped", "kind", kind.String(), "reason", reason.String(), "err", cause)
	if _, err := callWithRetry(ctx, "skipping a copy", w.cfg.FinishRetryDelays, log, func(ctx context.Context) (*cinemav1.SkipCopyResponse, error) {
		return w.api.SkipCopy(ctx, &cinemav1.SkipCopyRequest{JobId: e.JobID, LeaseToken: e.LeaseToken, Kind: kind, Reason: reason, Error: cause.Error()})
	}); err != nil {
		log.Warn("could not report a skipped copy", "kind", kind.String(), "err", err)
	}
}

// saveEntry saves e and logs a failure, which only costs a restart some repeated work.
func (w *Worker) saveEntry(e *copyEntry, log *slog.Logger) {
	if err := e.save(); err != nil {
		log.Warn("could not save a queued title", "err", err)
	}
}

func syncFile(path string) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}
