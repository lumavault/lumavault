package worker

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"time"

	"connectrpc.com/connect/v2"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
)

// errNotWaiting marks a track that is gone or no longer wants a stereo fallback.
var errNotWaiting = errors.New("the track does not wait for a stereo fallback")

// stereoFailures counts a track's failed tries by the limit each counts toward, so an unreadable
// object does not use up the fewer tries ffmpeg gets.
type stereoFailures map[int]int

func (f stereoFailures) total() int {
	n := 0
	for _, count := range f {
		n += count
	}
	return n
}

// runStereo makes the stereo fallbacks the API asks for, one track at a time, until ctx ends. It
// works only while no job runs and no copy is to be made, and drops the track in hand once a job is
// claimed.
func (w *Worker) runStereo(ctx context.Context) {
	// failures counts each track's failed tries that may be the track's own fault.
	failures := map[string]stereoFailures{}
	wait := &backoff{min: w.cfg.RetryBackoff, max: w.cfg.RetryBackoffMax}
	pause := w.cfg.PollInterval
	for sleepUntil(ctx, time.Now().Add(pause)) == nil {
		pause = w.cfg.PollInterval
		turn, stop := w.startStereoTurn(ctx)
		if turn == nil {
			continue
		}
		waiting, made, err := w.makeStereoFallbacks(turn, failures, wait)
		stopped := turn.Err() != nil
		stop(nil)
		switch {
		case stopped:
		case err != nil:
			pause = wait.failed()
			w.log.Warn("stereo work paused", "wait", pause, "err", err)
		case waiting == 0:
			wait.succeeded()
			pause = w.cfg.StereoPollInterval
		case made == 0:
			pause = wait.failed()
		}
	}
}

// startStereoTurn returns the context for some stereo work, which the next job ends, or nil while
// there is a job or a copy to make.
func (w *Worker) startStereoTurn(ctx context.Context) (context.Context, context.CancelCauseFunc) {
	w.runningMu.Lock()
	defer w.runningMu.Unlock()
	// A job queues its copies before it stops running, so none is missed between the two checks.
	if len(w.running) > 0 || w.copies.busy() {
		return nil, nil
	}
	turn, stop := context.WithCancelCause(ctx)
	w.stopStereo = stop
	return turn, stop
}

// makeStereoFallbacks makes the fallbacks of the one file the API names, and returns how many tracks
// it waits for and how many were made. A track that fails does not stop the others. It returns an
// error for a failure that is not the track's, since the others would meet it too.
func (w *Worker) makeStereoFallbacks(ctx context.Context, failures map[string]stereoFailures, wait *backoff) (waiting, made int, err error) {
	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	res, err := w.api.ClaimStereoFallback(rpcCtx, &cinemav1.ClaimStereoFallbackRequest{})
	cancel()
	if err != nil {
		return 0, 0, fmt.Errorf("ask for stereo work: %w", err)
	}
	tracks := res.GetTracks()
	// A track that failed before goes last, so it cannot hold the others up.
	slices.SortStableFunc(tracks, func(a, b *cinemav1.StereoFallbackTrack) int {
		return cmp.Compare(failures[a.GetAudioTrackId()].total(), failures[b.GetAudioTrackId()].total())
	})
	for _, track := range tracks {
		id := track.GetAudioTrackId()
		log := w.log.With("audio_track", id, "object", track.GetObjectId())
		started := time.Now()
		err := w.makeStereoFallback(ctx, track, wait, log)
		limit := stereoFailureLimit(err)
		switch {
		case err == nil:
			made++
			delete(failures, id)
			wait.succeeded()
			log.Info("stereo fallback added", "took", time.Since(started).Round(time.Millisecond).String())
		case ctx.Err() != nil:
			log.Info("stereo work stopped", "reason", context.Cause(ctx))
			return len(tracks), made, nil
		case errors.Is(err, errNotWaiting):
			delete(failures, id)
			log.Info("the track does not wait for its stereo fallback anymore", "err", err)
		case limit == 0:
			return len(tracks), made, err
		default:
			if failures[id] == nil {
				failures[id] = stereoFailures{}
			}
			failures[id][limit]++
			log.Warn("stereo fallback failed", "failures", failures[id][limit], "limit", limit, "err", err)
			if failures[id][limit] < limit {
				continue
			}
			if err := w.skipStereoFallback(ctx, id, err, log); err != nil {
				return len(tracks), made, err
			}
			delete(failures, id)
		}
	}
	return len(tracks), made, nil
}

// stereoFailureLimit is how many failures like err give a track up for good, or zero when err is not
// the track's fault.
func stereoFailureLimit(err error) int {
	var exit *exec.ExitError
	ffmpegFailed := errors.As(err, &exit)
	switch {
	case diskFull(err):
		return 0
	case errors.Is(err, upload.ErrUnreadable), errors.Is(err, convert.ErrStalled), ffmpegFailed && !exit.Exited():
		return constants.StereoMaxDoubtfulErrors
	case ffmpegFailed, errors.Is(err, convert.ErrNoAudio), connect.CodeOf(err) == connect.CodeInvalidArgument:
		return constants.StereoMaxErrors
	}
	return 0
}

// makeStereoFallback reads a stored track, makes its stereo fallback and adds it.
func (w *Worker) makeStereoFallback(ctx context.Context, track *cinemav1.StereoFallbackTrack, wait *backoff, log *slog.Logger) error {
	dir := filepath.Join(w.cfg.Dir, constants.StereoDirName)
	srcDir := filepath.Join(dir, constants.SourceDirName)
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			log.Warn("could not delete the stereo folder", "dir", dir, "err", err)
		}
	}()
	if err := os.MkdirAll(srcDir, constants.JobDirPerm); err != nil {
		return err
	}
	space := w.disk.Space(srcDir, log)
	defer space.Close()
	space.WritingCopy(dir)

	src, dst := filepath.Join(srcDir, constants.StereoFileName), filepath.Join(dir, constants.StereoFileName)
	if err := w.uploader.Read(ctx, track.GetObjectId(), track.GetReadTicket(), src, space.Reserve); err != nil {
		return err
	}
	if err := w.converter.StereoFallback(ctx, src, dst); err != nil {
		return err
	}
	// The fallback can wait for room in the library for days, and the source is no use by then.
	if err := os.RemoveAll(srcDir); err != nil {
		return err
	}
	space.ReleaseSource()
	plan, err := upload.PlanFile(dst, nil)
	if err != nil {
		return err
	}
	return w.saveStereoFallback(ctx, track.GetAudioTrackId(), dst, plan, wait, log)
}

// saveStereoFallback uploads a made fallback and adds it to its track. While the library is full or a
// service is down it keeps the file and tries again, so the track is not read and mixed anew each
// time.
func (w *Worker) saveStereoFallback(ctx context.Context, trackID, path string, plan upload.Plan, wait *backoff, log *slog.Logger) error {
	objectID := ""
	for {
		var err error
		if objectID == "" {
			objectID, err = w.uploadStereoFallback(ctx, trackID, path, plan)
		}
		if err == nil {
			err = w.addStereoFallback(ctx, trackID, objectID, log)
		}
		switch code := connect.CodeOf(err); {
		case err == nil:
			return nil
		case ctx.Err() != nil:
			return context.Cause(ctx)
		case code == connect.CodeFailedPrecondition:
			return fmt.Errorf("%w: %w", errNotWaiting, err)
		case code == connect.CodeInvalidArgument:
			return err
		case code == connect.CodeNotFound, code == connect.CodeAlreadyExists:
			// The uploaded object is no use anymore, but the file is.
			objectID = ""
		}
		pause := wait.failed()
		log.Warn("could not save a stereo fallback yet", "wait", pause, "err", err)
		if err := sleepUntil(ctx, time.Now().Add(pause)); err != nil {
			return err
		}
	}
}

// uploadStereoFallback gets a ticket for the file and stores it on the Gateway.
func (w *Worker) uploadStereoFallback(ctx context.Context, trackID, path string, plan upload.Plan) (string, error) {
	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	defer cancel()
	prepared, err := w.api.PrepareStereoFallbackUpload(rpcCtx, &cinemav1.PrepareStereoFallbackUploadRequest{
		AudioTrackId: trackID, SizeBytes: uint64(plan.SizeBytes), ManifestHash: plan.ManifestHash(),
	})
	if err != nil {
		return "", err
	}
	objectID, err := w.uploader.Upload(ctx, path, plan, prepared.GetUploadTicket())
	if err != nil {
		// Drops the Gateway's code, which would read as the API's answer about the track.
		return "", fmt.Errorf("upload the stereo fallback: %v", err)
	}
	return objectID, nil
}

// addStereoFallback attaches an uploaded fallback to its track. The object exists by now, so a job or
// a shutdown leaves the call a moment to finish instead of leaving the object unclaimed.
func (w *Worker) addStereoFallback(ctx context.Context, trackID, objectID string, log *slog.Logger) error {
	ctx, stop := withShutdownBudget(ctx, constants.ShutdownBudget)
	defer stop()
	_, err := callWithRetry(ctx, "adding a stereo fallback", w.cfg.FinishRetryDelays, log, func(ctx context.Context) (*cinemav1.AddStereoFallbackResponse, error) {
		return w.api.AddStereoFallback(ctx, &cinemav1.AddStereoFallbackRequest{AudioTrackId: trackID, ObjectId: objectID})
	})
	return err
}

// skipStereoFallback tells the API that no fallback can be made for a track, which is for good.
func (w *Worker) skipStereoFallback(ctx context.Context, trackID string, cause error, log *slog.Logger) error {
	log.Error("giving up on a stereo fallback", "err", cause)
	_, err := callWithRetry(ctx, "skipping a stereo fallback", w.cfg.FinishRetryDelays, log, func(ctx context.Context) (*cinemav1.SkipStereoFallbackResponse, error) {
		return w.api.SkipStereoFallback(ctx, &cinemav1.SkipStereoFallbackRequest{AudioTrackId: trackID, Error: cause.Error()})
	})
	if err != nil {
		return fmt.Errorf("skip a stereo fallback: %w", err)
	}
	return nil
}
