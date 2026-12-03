// Package worker claims download jobs from the API and runs several at once: fetch, store on
// the Gateway, then finish or fail each job, renewing its lease while it works.
package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
)

var (
	errCancelled = errors.New("job cancelled or lease lost")
	errLeaseLate = errors.New("lease expired before it could be renewed")
)

// Uploader stores a local file on the Gateway with an upload ticket and returns its object ID.
type Uploader interface {
	Upload(ctx context.Context, path, ticket string) (string, error)
}

// Converter writes a source file to dst as the standard MP4.
type Converter interface {
	Convert(ctx context.Context, src, dst string) error
}

// Tunnel reports whether traffic leaves through the VPN. Check returns nil only when it does.
type Tunnel interface {
	Check(ctx context.Context) error
}

// Config sets how the worker paces itself.
type Config struct {
	// Jobs is how many jobs run at once.
	Jobs int
	// Dir holds one temp folder per running job. Run empties it first.
	Dir string
	// DiskCapBytes caps the temp space all running jobs reserve together.
	DiskCapBytes uint64
	// PollInterval is the wait before asking again when the queue was empty.
	PollInterval time.Duration
	// ProgressInterval is how often a running job reports progress, which renews its lease.
	ProgressInterval time.Duration
}

// Worker runs download jobs.
type Worker struct {
	api       cinemav1connect.CinemaSourcesServiceClient
	uploader  Uploader
	fetcher   fetch.Fetcher
	converter Converter
	tunnel    Tunnel
	disk      *tempdisk.Disk
	cfg       Config
	log       *slog.Logger
}

// New returns a Worker.
func New(api cinemav1connect.CinemaSourcesServiceClient, uploader Uploader, fetcher fetch.Fetcher, converter Converter, tunnel Tunnel, cfg Config, log *slog.Logger) *Worker {
	return &Worker{
		api: api, uploader: uploader, fetcher: fetcher, converter: converter, tunnel: tunnel,
		disk: tempdisk.New(cfg.DiskCapBytes), cfg: cfg, log: log,
	}
}

// Run deletes temp files a crash left behind, then claims and runs jobs until ctx is
// cancelled, and waits for running jobs to stop. It claims nothing while the tunnel is down.
// Jobs stopped by shutdown are not failed; their leases expire and the API queues them again.
func (w *Worker) Run(ctx context.Context) {
	if err := tempdisk.Sweep(w.cfg.Dir); err != nil {
		w.log.Warn("could not delete leftover temp files", "dir", w.cfg.Dir, "err", err)
	}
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

// claim asks the API for a job, but only while the tunnel is up: the API stays reachable when
// the tunnel drops, and a claimed job could then only fail.
func (w *Worker) claim(ctx context.Context) (*cinemav1.DownloadTask, error) {
	if err := w.tunnel.Check(ctx); err != nil {
		return nil, fmt.Errorf("not claiming: %w", err)
	}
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

// attempt fetches one candidate into a fresh temp folder, converts it to the standard file,
// stores that, and finishes the job.
func (w *Worker) attempt(ctx context.Context, task *cinemav1.DownloadTask, dir string, lease *lease) error {
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	srcDir := filepath.Join(dir, constants.SourceDirName)
	if err := os.MkdirAll(srcDir, constants.JobDirPerm); err != nil {
		return err
	}
	space := w.disk.Space()
	defer space.Close()
	src, err := w.fetcher.Fetch(ctx, task, srcDir, space, lease.setProgress)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, convertedName(src))
	if err := w.converter.Convert(ctx, src, path); err != nil {
		return fmt.Errorf("convert: %w", err)
	}
	if err := os.RemoveAll(srcDir); err != nil {
		return err
	}
	space.ReleaseSource()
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

// convertedName is the source's name with the standard file's extension.
func convertedName(src string) string {
	base := filepath.Base(src)
	stem := strings.TrimSuffix(base, filepath.Ext(base))
	if stem == "" {
		stem = constants.DefaultSourceName
	}
	return stem + constants.ConvertedExt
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
