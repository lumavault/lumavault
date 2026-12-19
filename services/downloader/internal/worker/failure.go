package worker

import (
	"errors"
	"sync"
	"syscall"
	"time"

	"connectrpc.com/connect/v2"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/relay"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
)

// failureKind says who is to blame for a failed attempt, which decides what the API does next.
type failureKind int

const (
	// failRelease blames the release: it uses an attempt, records release history, and clears
	// queued siblings that share the torrent.
	failRelease failureKind = iota
	// failSkip moves to the next candidate without blaming the release, for a candidate that is
	// fine but cannot be stored here right now.
	failSkip
	// failRetry requeues the job on the same candidate, for an error that is the host's or a
	// service's fault and may pass on a later try.
	failRetry
	// failWrongAudio moves to the next candidate without blaming the release, for a file with
	// no audio track in the job's chosen language, which another job's language may still want.
	failWrongAudio
)

// retryableError marks an error from the host or a service rather than from the release.
type retryableError struct{ err error }

func (e *retryableError) Error() string { return e.err.Error() }
func (e *retryableError) Unwrap() error { return e.err }

// retryable marks err as not the release's fault. It returns nil for a nil err.
func retryable(err error) error {
	if err == nil {
		return nil
	}
	return &retryableError{err: err}
}

// wire is the kind as FailDownloadJob takes it.
func (k failureKind) wire() cinemav1.DownloadFailureKind {
	switch k {
	case failSkip:
		return cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_SKIPPED
	case failRetry:
		return cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RETRYABLE
	case failWrongAudio:
		return cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_WRONG_AUDIO
	default:
		return cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RELEASE
	}
}

// classify decides the kind of a failed attempt. A full library never reaches here, since the
// upload waits for storage instead. Skips and files missing the chosen audio come first so a
// candidate that can never fit is not retried forever. Any other error while the VPN is down
// is retryable, since the claim loop waits for the tunnel before trying again. An API
// rejection of the file itself (InvalidArgument) still blames the release even when the call
// was marked retryable. A stalled ffmpeg, a full scratch disk, or one whose free space cannot
// be read points at the machine, not the release, so all retry.
func classify(err error, vpnDown bool) failureKind {
	switch {
	case errors.Is(err, relay.ErrWrongAudio):
		return failWrongAudio
	case errors.Is(err, tempdisk.ErrTooLarge),
		errors.Is(err, errNotHigherPreset),
		errors.Is(err, errDurationOff):
		return failSkip
	case vpnDown, errors.Is(err, convert.ErrStalled), diskFull(err), errors.Is(err, tempdisk.ErrUnreadable):
		return failRetry
	case connect.CodeOf(err) == connect.CodeInvalidArgument:
		return failRelease
	}
	var r *retryableError
	if errors.As(err, &r) {
		return failRetry
	}
	return failRelease
}

// diskFull reports whether err comes from a disk or quota with no room left, from any step that
// writes scratch: a fetch, a conversion, or upload staging.
func diskFull(err error) bool {
	return errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EDQUOT)
}

// backoff pauses claims after retryable failures, doubling the pause each time up to max. A
// finished job resets it.
type backoff struct {
	min, max time.Duration

	mu    sync.Mutex
	delay time.Duration
	until time.Time
}

func (b *backoff) failed() time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.delay = min(max(b.delay*2, b.min), b.max)
	b.until = time.Now().Add(b.delay)
	return b.delay
}

func (b *backoff) succeeded() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.delay, b.until = 0, time.Time{}
}

func (b *backoff) paused() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return time.Now().Before(b.until)
}
