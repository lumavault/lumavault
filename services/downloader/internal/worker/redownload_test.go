package worker

import (
	"context"
	"sync/atomic"
	"testing"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// priorityConverter is an hlsConverter that records whether it converted at low priority.
type priorityConverter struct {
	hlsConverter
	low *atomic.Bool
}

func (c priorityConverter) Convert(ctx context.Context, src, dir, language string) (convert.HLS, error) {
	c.low.Store(convert.PriorityOf(ctx) == convert.PriorityRedownload)
	return c.hlsConverter.Convert(ctx, src, dir, language)
}

func TestFinishReportsTheConversionRule(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	low := &atomic.Bool{}
	h := start(t, api, localFetcher{path}, 1, options{converter: priorityConverter{low: low}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.finishes["job-1"].GetConversionRuleVersion(); got != constants.ConversionRuleVersion {
		t.Errorf("conversion rule version = %d, want %d", got, constants.ConversionRuleVersion)
	}
	if low.Load() {
		t.Error("a request converted at low priority")
	}
}

func TestRedownloadConvertsAtLowPriority(t *testing.T) {
	path, _ := localFile(t, 1024)
	redownload := task("job-1", "https://example.com/movie.mp4")
	redownload.Kind = cinemav1.DownloadJobKind_DOWNLOAD_JOB_KIND_REDOWNLOAD
	api := newFakeAPI(redownload)
	low := &atomic.Bool{}
	h := start(t, api, localFetcher{path}, 1, options{converter: priorityConverter{low: low}})
	h.waitDone(t, 1)
	h.shutdown()

	if !low.Load() {
		t.Error("a re-download did not convert at low priority")
	}
}
