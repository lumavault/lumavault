package worker

import (
	"context"
	"errors"
	"log/slog"
	"testing"
	"time"

	"connectrpc.com/connect/v2"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
)

// scriptedFinisher fails with each of errs in turn, then succeeds.
type scriptedFinisher struct {
	errs  []error
	calls int
}

func (f *scriptedFinisher) FinishDownloadJob(ctx context.Context, req *cinemav1.FinishDownloadJobRequest) (*cinemav1.FinishDownloadJobResponse, error) {
	f.calls++
	if f.calls <= len(f.errs) {
		return nil, f.errs[f.calls-1]
	}
	return &cinemav1.FinishDownloadJobResponse{MediaFileId: "file-" + req.GetJobId()}, nil
}

func TestFinishWithRetry(t *testing.T) {
	unavailable := connect.NewError(connect.CodeUnavailable, "metadata catalog is unavailable")
	aborted := connect.NewError(connect.CodeAborted, "the title changed while finishing, try again")
	invalid := connect.NewError(connect.CodeInvalidArgument, "unsupported media format")
	stale := connect.NewError(connect.CodeFailedPrecondition, "lease is stale")
	delays := []time.Duration{0, 0, 0, 0}

	tests := []struct {
		name      string
		errs      []error
		wantCalls int
		wantErr   error
	}{
		{name: "first try", wantCalls: 1},
		{name: "passing failures then success", errs: []error{unavailable, aborted}, wantCalls: 3},
		{name: "invalid argument is not retried", errs: []error{invalid}, wantCalls: 1, wantErr: invalid},
		{name: "stale lease is not retried", errs: []error{unavailable, stale}, wantCalls: 2, wantErr: stale},
		{
			name:      "gives up after every delay",
			errs:      []error{unavailable, unavailable, unavailable, unavailable, unavailable, unavailable},
			wantCalls: len(delays) + 1,
			wantErr:   unavailable,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			api := &scriptedFinisher{errs: tt.errs}
			res, err := finishWithRetry(t.Context(), api, &cinemav1.FinishDownloadJobRequest{JobId: "job-1"}, delays, time.Minute, slog.New(slog.DiscardHandler))
			if api.calls != tt.wantCalls {
				t.Errorf("calls = %d, want %d", api.calls, tt.wantCalls)
			}
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if tt.wantErr == nil && res.GetMediaFileId() != "file-job-1" {
				t.Errorf("media file = %q, want file-job-1", res.GetMediaFileId())
			}
		})
	}
}

func TestFinishWithRetryKeepsTryingWithinShutdownBudget(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	api := &scriptedFinisher{errs: []error{connect.NewError(connect.CodeUnavailable, "down")}}
	res, err := finishWithRetry(ctx, api, &cinemav1.FinishDownloadJobRequest{JobId: "job-1"}, []time.Duration{0}, time.Minute, slog.New(slog.DiscardHandler))
	if err != nil || res.GetMediaFileId() != "file-job-1" {
		t.Fatalf("res, err = %v, %v; want file-job-1 after a retry despite shutdown", res, err)
	}
}

func TestFinishWithRetryStopsAfterShutdownBudget(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	down := connect.NewError(connect.CodeUnavailable, "down")
	api := &scriptedFinisher{errs: []error{down, down}}
	start := time.Now()
	_, err := finishWithRetry(ctx, api, &cinemav1.FinishDownloadJobRequest{JobId: "job-1"}, []time.Duration{time.Hour, time.Hour}, 20*time.Millisecond, slog.New(slog.DiscardHandler))
	if !errors.Is(err, down) {
		t.Fatalf("err = %v, want %v", err, down)
	}
	if api.calls != 1 {
		t.Errorf("calls = %d, want 1 before the budget ran out", api.calls)
	}
	if waited := time.Since(start); waited > time.Second {
		t.Errorf("waited %v, want about the 20ms budget", waited)
	}
}
