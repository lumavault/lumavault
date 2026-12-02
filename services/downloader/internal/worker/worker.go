// Package worker claims download jobs from the API and runs several at once: fetch, store on
// the Gateway, then finish or fail each job, renewing its lease while it works.
package worker

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
)

var (
	errCancelled = errors.New("job cancelled or lease lost")
	errLeaseLate = errors.New("lease expired before it could be renewed")
)

// Uploader stores a local file on the Gateway with an upload ticket and returns its object ID.
type Uploader interface {
	Upload(ctx context.Context, path, ticket string) (string, error)
}

// Config sets how the worker paces itself.
type Config struct {
	// Jobs is how many jobs run at once.
	Jobs int
	// Dir holds one temp folder per running job.
	Dir string
	// PollInterval is the wait before asking again when the queue was empty.
	PollInterval time.Duration
	// ProgressInterval is how often a running job reports progress, which renews its lease.
	ProgressInterval time.Duration
}

// Worker runs download jobs.
type Worker struct {
	api      cinemav1connect.CinemaSourcesServiceClient
	uploader Uploader
	fetcher  fetch.Fetcher
	cfg      Config
	log      *slog.Logger
}

// New returns a Worker.
func New(api cinemav1connect.CinemaSourcesServiceClient, uploader Uploader, fetcher fetch.Fetcher, cfg Config, log *slog.Logger) *Worker {
	return &Worker{api: api, uploader: uploader, fetcher: fetcher, cfg: cfg, log: log}
}

// Run claims and runs jobs until ctx is cancelled, then waits for running jobs to stop. Jobs
// stopped by shutdown are not failed; their leases expire and the API queues them again.
func (w *Worker) Run(ctx context.Context) {
	slots := make(chan struct{}, w.cfg.Jobs)
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			return
		}
		task, err := w.claim(ctx)
		if task == nil {
			<-slots
			if err != nil && ctx.Err() == nil {
				w.log.Warn("claim failed", "err", err)
			}
			select {
			case <-time.After(w.cfg.PollInterval):
			case <-ctx.Done():
				return
			}
			continue
		}
		wg.Go(func() {
			defer func() { <-slots }()
			w.runJob(ctx, task)
		})
	}
}

func (w *Worker) claim(ctx context.Context) (*cinemav1.DownloadTask, error) {
	ctx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	defer cancel()
	res, err := w.api.ClaimDownloadJob(ctx, &cinemav1.ClaimDownloadJobRequest{})
	return res.GetTask(), err
}

// runJob tries the task's candidate, and each next candidate the API hands back after a
// failure, until one is stored, the job runs out of candidates, or it is stopped.
func (w *Worker) runJob(ctx context.Context, task *cinemav1.DownloadTask) {
	jobID := task.GetJobId()
	log := w.log.With("job", jobID)
	dir := filepath.Join(w.cfg.Dir, jobID)
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			log.Warn("could not delete temp folder", "dir", dir, "err", err)
		}
	}()

	jobCtx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	lease := newLease(task)
	go w.keepLease(jobCtx, stop, jobID, lease, log)

	for {
		log.Info("job started", "location", describe(task.GetLocation()))
		err := w.attempt(jobCtx, task, dir, lease)
		if err == nil {
			log.Info("job finished")
			return
		}
		if jobCtx.Err() != nil {
			log.Info("job stopped", "reason", context.Cause(jobCtx))
			return
		}
		log.Warn("candidate failed", "err", err)
		next, ferr := w.fail(ctx, jobID, lease.token(), err)
		if ferr != nil {
			log.Warn("could not report the failure; the lease will expire", "err", ferr)
			return
		}
		if next == nil {
			log.Info("job has no candidates left")
			return
		}
		task = next
		lease.reset(task)
	}
}

// attempt fetches one candidate into a fresh temp folder, stores it, and finishes the job.
func (w *Worker) attempt(ctx context.Context, task *cinemav1.DownloadTask, dir string, lease *lease) error {
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	if err := os.MkdirAll(dir, constants.JobDirPerm); err != nil {
		return err
	}
	path, err := w.fetcher.Fetch(ctx, task, dir, lease.setProgress)
	if err != nil {
		return err
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}

	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	prepared, err := w.api.PrepareDownloadUpload(rpcCtx, &cinemav1.PrepareDownloadUploadRequest{
		JobId: task.GetJobId(), LeaseToken: lease.token(), SizeBytes: uint64(info.Size()),
	})
	cancel()
	if err != nil {
		return err
	}
	objectID, err := w.uploader.Upload(ctx, path, prepared.GetUploadTicket())
	if err != nil {
		return err
	}

	// Once the object exists, finishing beats leaving it unclaimed, so shutdown does not cut
	// this call short. A cancelled job is still refused by the API.
	rpcCtx, cancel = context.WithTimeout(context.WithoutCancel(ctx), constants.RPCTimeout)
	defer cancel()
	_, err = w.api.FinishDownloadJob(rpcCtx, &cinemav1.FinishDownloadJobRequest{
		JobId: task.GetJobId(), LeaseToken: lease.token(), ObjectId: objectID,
	})
	return err
}

func (w *Worker) fail(ctx context.Context, jobID, token string, cause error) (*cinemav1.DownloadTask, error) {
	ctx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	defer cancel()
	res, err := w.api.FailDownloadJob(ctx, &cinemav1.FailDownloadJobRequest{
		JobId: jobID, LeaseToken: token, Error: cause.Error(),
	})
	return res.GetNext(), err
}

// keepLease reports progress on a timer, which renews the lease, and stops the job when the
// API says it was cancelled or the lease runs out before a renewal gets through.
func (w *Worker) keepLease(ctx context.Context, stop context.CancelCauseFunc, jobID string, l *lease, log *slog.Logger) {
	ticker := time.NewTicker(w.cfg.ProgressInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		downloaded, total := l.progress()
		req := &cinemav1.ReportDownloadProgressRequest{JobId: jobID, LeaseToken: l.token(), DownloadedBytes: downloaded}
		if total > 0 {
			req.TotalBytes = &total
		}
		rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
		res, err := w.api.ReportDownloadProgress(rpcCtx, req)
		cancel()
		switch {
		case err != nil && ctx.Err() == nil:
			log.Warn("progress report failed", "err", err)
			if time.Now().After(l.expiresAt()) {
				stop(errLeaseLate)
				return
			}
		case err != nil:
			return
		case res.GetCancelled():
			stop(errCancelled)
			return
		default:
			l.renewed(res.GetLeaseExpiresAt().AsTime())
		}
	}
}

func describe(loc *cinemav1.DownloadLocation) string {
	if t := loc.GetTorrent(); t != nil {
		return "torrent " + t.GetInfoHash()
	}
	if loc.GetHttpsUrl() != "" {
		return "https"
	}
	return "unknown"
}
