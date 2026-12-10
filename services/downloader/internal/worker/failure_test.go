package worker

import (
	"errors"
	"fmt"
	"os"
	"syscall"
	"testing"

	"connectrpc.com/connect/v2"

	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
)

func TestClassify(t *testing.T) {
	stall := errors.New("no bytes for 5m")
	tests := []struct {
		name    string
		err     error
		vpnDown bool
		want    failureKind
	}{
		{"source error blames the release", stall, false, failRelease},
		{"source error with vpn down retries", stall, true, failRetry},
		{"marked error retries", retryable(errors.New("gateway unreachable")), false, failRetry},
		{"wrapped marked error retries", fmt.Errorf("upload: %w", retryable(errors.New("eof"))), false, failRetry},
		{"too large for temp disk skips", fmt.Errorf("fetch: %w", tempdisk.ErrTooLarge), false, failSkip},
		{"too large skips even with vpn down", tempdisk.ErrTooLarge, true, failSkip},
		{"lower preset upgrade skips", fmt.Errorf("%w: 720p", errNotHigherPreset), false, failSkip},
		{"duration off upgrade skips", errDurationOff, false, failSkip},
		{"failed storage wait retries", retryable(fmt.Errorf("%w; could not report the wait for storage: %w", connect.NewError(connect.CodeResourceExhausted, "Cinema is full right now"), connect.NewError(connect.CodeUnavailable, "down"))), false, failRetry},
		{"rejected file blames the release", retryable(connect.NewError(connect.CodeInvalidArgument, "unsupported media format")), false, failRelease},
		{"unavailable api retries", retryable(connect.NewError(connect.CodeUnavailable, "down")), false, failRetry},
		{"unreadable scratch disk retries", fmt.Errorf("fetch: %w", fmt.Errorf("%w: %w", tempdisk.ErrUnreadable, os.ErrNotExist)), false, failRetry},
		{"stalled ffmpeg retries", fmt.Errorf("convert: ffmpeg %w for 2m0s", convert.ErrStalled), false, failRetry},
		{"full disk while fetching retries", fmt.Errorf("candidate 0: %w", &os.PathError{Op: "write", Path: "/scratch/job/movie.mkv", Err: syscall.ENOSPC}), false, failRetry},
		{"full disk while converting retries", fmt.Errorf("convert: ffmpeg failed: exit status 1 (%w): No space left on device", syscall.ENOSPC), false, failRetry},
		{"exceeded quota while converting retries", fmt.Errorf("convert: ffmpeg failed: exit status 1 (%w): Disk quota exceeded", syscall.EDQUOT), false, failRetry},
		{"full disk while staging an upload retries", fmt.Errorf("upload: %w", &os.PathError{Op: "write", Path: "/scratch/job/seg.ts", Err: syscall.ENOSPC}), false, failRetry},
		{"disk-full text without the error blames the release", errors.New("ffmpeg failed: no space left on device"), false, failRelease},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := classify(tt.err, tt.vpnDown); got != tt.want {
				t.Errorf("classify = %d, want %d", got, tt.want)
			}
		})
	}
}

func TestRetryableKeepsMessageAndNil(t *testing.T) {
	if retryable(nil) != nil {
		t.Error("retryable(nil) is not nil")
	}
	inner := errors.New("disk gone")
	err := retryable(inner)
	if err.Error() != "disk gone" || !errors.Is(err, inner) {
		t.Errorf("retryable changed the error: %v", err)
	}
}
