package worker

import (
	"context"
	"sync/atomic"
	"testing"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/fakegateway"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
)

// countingFetcher counts the fetches it makes, so a test can tell the file was kept.
type countingFetcher struct {
	fetch.Fetcher
	n atomic.Int32
}

func (c *countingFetcher) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	c.n.Add(1)
	return c.Fetcher.Fetch(ctx, task, dir, space, report)
}

func TestGatewayFullWaitsAndUploadsTheSameFileAgain(t *testing.T) {
	path, data := localFile(t, 1000)
	gw := fakegateway.New(uploadTicket)
	gw.SetFull(true)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	api.onWait = func(string) { gw.SetFull(false) }
	fetcher := &countingFetcher{Fetcher: localFetcher{path}}
	h := start(t, api, fetcher, 1, options{gateway: gw})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.waits["job-1"]; len(got) != 1 {
		t.Fatalf("waits = %v, want one", got)
	}
	if got := api.failures["job-1"]; len(got) != 0 {
		t.Errorf("failures = %v, want none so no attempt is used", got)
	}
	if n := fetcher.n.Load(); n != 1 {
		t.Errorf("fetched %d times, want the file kept from the first fetch", n)
	}
	if _, stored, ok := h.gateway.Object(api.finished["job-1"]); !ok || string(stored) != string(data) {
		t.Error("the file was not stored after the wait")
	}
	h.assertTempEmpty(t)
}

func TestTicketRefusedForSpaceWaitsWithoutFailing(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	api.refusePrepare = 2
	h := start(t, api, localFetcher{path}, 1)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.waits["job-1"]; len(got) != 2 {
		t.Errorf("waits = %v, want two", got)
	}
	if got := api.failures["job-1"]; len(got) != 0 {
		t.Errorf("failures = %v, want none", got)
	}
	if _, ok := api.finished["job-1"]; !ok {
		t.Error("job did not finish once the ticket was granted")
	}
}

func TestJobStopsWhenTheStorageWaitIsOver(t *testing.T) {
	path, _ := localFile(t, 1000)
	gw := fakegateway.New(uploadTicket)
	gw.SetFull(true)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	api.giveUpAfter = 3
	h := start(t, api, localFetcher{path}, 1, options{gateway: gw})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.waits["job-1"]; len(got) != 3 {
		t.Errorf("waits = %v, want three", got)
	}
	if got := api.failures["job-1"]; len(got) != 0 {
		t.Errorf("failures = %v, want none: the API already ended the job", got)
	}
	if _, ok := api.finished["job-1"]; ok {
		t.Error("job finished although storage stayed full")
	}
	h.assertTempEmpty(t)
}
