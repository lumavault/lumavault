package worker

import (
	"context"
	"log/slog"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// reported is the part of a progress report whose change triggers a new report.
type reported struct {
	downloaded uint64
	stalled    bool
	step       cinemav1.DownloadStep
	downloader statusChange
	// copyKind and copyPercent are the copy progress, which moves once every few minutes.
	copyKind    cinemav1.CopyKind
	copyPercent uint32
}

// keepLease checks the job every check interval and reports progress when its bytes, stall
// flag, step, copies, or the downloader's status changed, a file choice is waiting, or its fetch is
// live, its conversion reports, or it saves, so live stats and progress go out every check,
// and otherwise once per progress interval so the lease is renewed while nothing moves. It stops the job when the API says it was cancelled
// or the lease runs out before a renewal gets through.
func (w *Worker) keepLease(ctx context.Context, stop context.CancelCauseFunc, jobID string, l *lease, log *slog.Logger) {
	ticker := time.NewTicker(w.cfg.CheckInterval)
	defer ticker.Stop()
	var last reported
	var lastAt time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		s := l.state(time.Now())
		// Every report carries the downloader's status, which keeps it fresh while all slots are
		// full and claim polling stops.
		now := reported{downloaded: s.downloaded, step: s.step, downloader: w.statusChange(), copyKind: s.copying.GetKind(), copyPercent: s.copying.GetPercent()}
		if w.cfg.Relay != nil {
			now.stalled = w.cfg.Relay.Stalled(jobID)
		}
		if now == last && s.choice == nil && s.stats == nil && s.conversion == nil && s.saving == nil && time.Since(lastAt) < w.cfg.ProgressInterval {
			continue
		}
		req := &cinemav1.ReportDownloadProgressRequest{
			JobId: jobID, LeaseToken: s.token, DownloadedBytes: s.downloaded,
			Stalled: now.stalled, Step: s.step, FileChoice: s.choice, Stats: s.stats,
			Downloader: w.status(), Conversion: s.conversion, Saving: s.saving, Copy: s.copying,
		}
		if s.total > 0 {
			req.TotalBytes = &s.total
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
			last, lastAt = now, time.Now()
			l.choiceSent(s.choice)
			l.copySent(s.copying)
			l.renewed(res.GetLeaseExpiresAt().AsTime())
		}
	}
}
