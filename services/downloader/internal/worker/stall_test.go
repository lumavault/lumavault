package worker

import (
	"context"
	"fmt"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// stallsOnce reports its first conversion as a stalled ffmpeg, then copies like copyConverter.
type stallsOnce struct {
	copyConverter
	calls *atomic.Int32
}

func (c stallsOnce) Convert(ctx context.Context, src, dst, hlsDir, language string) (convert.HLS, error) {
	if c.calls.Add(1) == 1 {
		return convert.HLS{}, fmt.Errorf("ffmpeg %w for 2m0s", convert.ErrStalled)
	}
	return c.copyConverter.Convert(ctx, src, dst, hlsDir, language)
}

func TestStalledConversionRequeuesAndTheQueueMovesOn(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "good"), task("job-2", "good"))
	h := start(t, api, localFetcher{path}, 1, options{converter: stallsOnce{calls: &atomic.Int32{}}, retryBackoff: 20 * time.Millisecond})
	h.waitDone(t, 2)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := []cinemav1.DownloadFailureKind{cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RETRYABLE}
	if got := api.failKinds["job-1"]; !slices.Equal(got, want) {
		t.Errorf("kinds = %v, want %v", got, want)
	}
	if _, ok := api.finished["job-2"]; !ok {
		t.Error("job-2 did not finish after job-1's conversion stalled")
	}
}
