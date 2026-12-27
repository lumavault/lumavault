package worker

import (
	"context"
	"log/slog"
	"time"

	"connectrpc.com/connect/v2"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// finisher is the one API call finishWithRetry makes.
type finisher interface {
	FinishDownloadJob(ctx context.Context, req *cinemav1.FinishDownloadJobRequest) (*cinemav1.FinishDownloadJobResponse, error)
}

// finishRetryCodes are the failures of FinishDownloadJob and the copy calls that may pass within
// seconds: the title changing mid-finish, a lost reply, or a TMDB or Postgres blip.
var finishRetryCodes = map[connect.Code]bool{
	connect.CodeAborted:           true,
	connect.CodeUnavailable:       true,
	connect.CodeDeadlineExceeded:  true,
	connect.CodeResourceExhausted: true,
}

// finishWithRetry calls FinishDownloadJob, waiting each of delays in turn before another try
// while the call fails with a code in finishRetryCodes. Giving up on uploaded files loses a
// finished download, so shutdown does not stop it at once: once ctx is done it keeps going for
// at most shutdownBudget, then returns the last error so the job can be released. The API
// answers a repeat for a job it already finished with the same media file.
func finishWithRetry(ctx context.Context, api finisher, req *cinemav1.FinishDownloadJobRequest, delays []time.Duration, shutdownBudget time.Duration, log *slog.Logger) (*cinemav1.FinishDownloadJobResponse, error) {
	budgetCtx, stop := withShutdownBudget(ctx, shutdownBudget)
	defer stop()
	return callWithRetry(budgetCtx, "finishing", delays, log, func(ctx context.Context) (*cinemav1.FinishDownloadJobResponse, error) {
		return api.FinishDownloadJob(ctx, req)
	})
}

// callWithRetry makes one API call, waiting each of delays in turn before another try while it
// fails with a code in finishRetryCodes. It returns the last error when ctx ends.
func callWithRetry[T any](ctx context.Context, what string, delays []time.Duration, log *slog.Logger, call func(ctx context.Context) (T, error)) (T, error) {
	for try := 0; ; try++ {
		rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
		res, err := call(rpcCtx)
		cancel()
		if err == nil || try == len(delays) || !finishRetryCodes[connect.CodeOf(err)] {
			return res, err
		}
		log.Warn(what+" failed, retrying", "attempt", try+1, "wait", delays[try], "err", err)
		select {
		case <-time.After(delays[try]):
		case <-ctx.Done():
			return res, err
		}
	}
}

// withShutdownBudget returns a context that outlives ctx by budget: it is cancelled budget
// after ctx is done, or when stop is called.
func withShutdownBudget(ctx context.Context, budget time.Duration) (context.Context, context.CancelFunc) {
	out, cancel := context.WithCancel(context.WithoutCancel(ctx))
	stopWatch := context.AfterFunc(ctx, func() {
		t := time.AfterFunc(budget, cancel)
		context.AfterFunc(out, func() { t.Stop() })
	})
	return out, func() {
		stopWatch()
		cancel()
	}
}
