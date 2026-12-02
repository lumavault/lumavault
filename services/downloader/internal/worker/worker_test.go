package worker

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"google.golang.org/protobuf/types/known/timestamppb"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/api"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/fakegateway"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
)

const (
	apiToken     = "admin-token"
	uploadTicket = "upload-ticket"
	waitTimeout  = 10 * time.Second
)

// fakeAPI is an in-memory CinemaSourcesService holding a queue of tasks.
type fakeAPI struct {
	cinemav1connect.UnimplementedCinemaSourcesServiceHandler

	mu        sync.Mutex
	queue     []*cinemav1.DownloadTask
	nextTasks map[string][]*cinemav1.DownloadTask
	cancelled map[string]bool
	reports   int
	finished  map[string]string
	failures  map[string][]string
	badAuth   int
	done      chan string
}

func newFakeAPI(tasks ...*cinemav1.DownloadTask) *fakeAPI {
	return &fakeAPI{
		queue:     tasks,
		nextTasks: map[string][]*cinemav1.DownloadTask{},
		cancelled: map[string]bool{},
		finished:  map[string]string{},
		failures:  map[string][]string{},
		done:      make(chan string, 16),
	}
}

func (a *fakeAPI) authed(ctx context.Context) error {
	info, ok := connect.CallInfoForServerContext(ctx)
	if ok && info.RequestHeader().Get(constants.AuthorizationHeader) == constants.BearerPrefix+apiToken {
		return nil
	}
	a.mu.Lock()
	a.badAuth++
	a.mu.Unlock()
	return connect.NewError(connect.CodeUnauthenticated, "no session")
}

func (a *fakeAPI) ClaimDownloadJob(ctx context.Context, _ *cinemav1.ClaimDownloadJobRequest) (*cinemav1.ClaimDownloadJobResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.queue) == 0 {
		return &cinemav1.ClaimDownloadJobResponse{}, nil
	}
	task := a.queue[0]
	a.queue = a.queue[1:]
	return &cinemav1.ClaimDownloadJobResponse{Task: task}, nil
}

func (a *fakeAPI) ReportDownloadProgress(ctx context.Context, req *cinemav1.ReportDownloadProgressRequest) (*cinemav1.ReportDownloadProgressResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.reports++
	return &cinemav1.ReportDownloadProgressResponse{
		LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute)),
		Cancelled:      a.cancelled[req.GetJobId()],
	}, nil
}

func (a *fakeAPI) PrepareDownloadUpload(ctx context.Context, req *cinemav1.PrepareDownloadUploadRequest) (*cinemav1.PrepareDownloadUploadResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	if req.GetSizeBytes() == 0 {
		return nil, connect.NewError(connect.CodeInvalidArgument, "size_bytes is required")
	}
	return &cinemav1.PrepareDownloadUploadResponse{UploadTicket: uploadTicket}, nil
}

func (a *fakeAPI) FinishDownloadJob(ctx context.Context, req *cinemav1.FinishDownloadJobRequest) (*cinemav1.FinishDownloadJobResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.finished[req.GetJobId()] = req.GetObjectId()
	a.mu.Unlock()
	a.done <- req.GetJobId()
	return &cinemav1.FinishDownloadJobResponse{MediaFileId: "file-" + req.GetJobId()}, nil
}

func (a *fakeAPI) FailDownloadJob(ctx context.Context, req *cinemav1.FailDownloadJobRequest) (*cinemav1.FailDownloadJobResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	id := req.GetJobId()
	a.failures[id] = append(a.failures[id], req.GetError())
	if next := a.nextTasks[id]; len(next) > 0 {
		a.nextTasks[id] = next[1:]
		return &cinemav1.FailDownloadJobResponse{Next: next[0]}, nil
	}
	a.done <- id
	return &cinemav1.FailDownloadJobResponse{}, nil
}

func task(jobID, url string) *cinemav1.DownloadTask {
	return &cinemav1.DownloadTask{
		JobId:          jobID,
		LeaseToken:     "lease-" + jobID,
		LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute)),
		Target:         &cinemav1.SourceTarget{Target: &cinemav1.SourceTarget_TmdbMovieId{TmdbMovieId: 603}},
		Location:       &cinemav1.DownloadLocation{Location: &cinemav1.DownloadLocation_HttpsUrl{HttpsUrl: url}},
	}
}

type harness struct {
	api     *fakeAPI
	gateway *fakegateway.Gateway
	dir     string
	stop    context.CancelFunc
	stopped chan struct{}
}

// start runs a Worker against the fake API and a fake Gateway until the test ends.
func start(t *testing.T, fake *fakeAPI, fetcher fetch.Fetcher, jobs int) *harness {
	t.Helper()
	server := connect.NewServer()
	cinemav1connect.RegisterCinemaSourcesServiceHandler(server, fake)
	mux := http.NewServeMux()
	connecthttp.Mount(mux, server)
	apiSrv := httptest.NewServer(http.StripPrefix(constants.RPCPrefix, mux))
	t.Cleanup(apiSrv.Close)
	gw := fakegateway.New(uploadTicket)
	t.Cleanup(gw.Server.Close)

	client := api.New(apiSrv.Client(), apiSrv.URL, apiToken)
	storage := lumavaultv1connect.NewStorageServiceClient(connect.NewClient(
		connecthttp.NewTransport(gw.Server.Client(), gw.Server.URL)))
	dir := t.TempDir()
	w := New(client, upload.New(storage, gw.Server.Client(), gw.Server.URL), fetcher, Config{
		Jobs: jobs, Dir: dir, PollInterval: 10 * time.Millisecond, ProgressInterval: 10 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	ctx, cancel := context.WithCancel(context.Background())
	h := &harness{api: fake, gateway: gw, dir: dir, stop: cancel, stopped: make(chan struct{})}
	go func() {
		w.Run(ctx)
		close(h.stopped)
	}()
	t.Cleanup(h.shutdown)
	return h
}

func (h *harness) shutdown() {
	h.stop()
	<-h.stopped
}

func (h *harness) waitDone(t *testing.T, want int) {
	t.Helper()
	for range want {
		select {
		case <-h.api.done:
		case <-time.After(waitTimeout):
			t.Fatal("timed out waiting for jobs to end")
		}
	}
}

func (h *harness) assertTempEmpty(t *testing.T) {
	t.Helper()
	entries, err := os.ReadDir(h.dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Errorf("temp folder still holds %d entries", len(entries))
	}
}

func localFile(t *testing.T, size int) (string, []byte) {
	t.Helper()
	data := make([]byte, size)
	for i := range data {
		data[i] = byte(i % 251)
	}
	path := filepath.Join(t.TempDir(), "movie.mp4")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path, data
}

func TestJobWithLocalFileEndsFinishedAndStored(t *testing.T) {
	path, data := localFile(t, 5*1024*1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	h := start(t, api, fetch.LocalFile{Path: path}, 6)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	objectID := api.finished["job-1"]
	obj, stored, ok := h.gateway.Object(objectID)
	if !ok {
		t.Fatalf("finished with object %q, which the Gateway does not have", objectID)
	}
	if !bytes.Equal(stored, data) || obj.GetFilename() != "movie.mp4" || obj.GetMimeType() != "video/mp4" {
		t.Errorf("stored %d bytes as %s (%s), want the local file", len(stored), obj.GetFilename(), obj.GetMimeType())
	}
	if api.badAuth != 0 {
		t.Errorf("%d calls arrived without the bearer token", api.badAuth)
	}
	h.assertTempEmpty(t)
}

// blockingFetcher holds every fetch until its context ends, counting how many run at once.
type blockingFetcher struct {
	mu      sync.Mutex
	running int
	peak    int
	started chan struct{}
}

func (b *blockingFetcher) Fetch(ctx context.Context, _ *cinemav1.DownloadTask, dir string, progress fetch.Progress) (string, error) {
	if err := os.WriteFile(filepath.Join(dir, "partial"), []byte("x"), 0o600); err != nil {
		return "", err
	}
	progress(1, 10)
	b.mu.Lock()
	b.running++
	b.peak = max(b.peak, b.running)
	b.mu.Unlock()
	b.started <- struct{}{}
	<-ctx.Done()
	b.mu.Lock()
	b.running--
	b.mu.Unlock()
	return "", ctx.Err()
}

func TestCancelledJobStopsAndCleansUp(t *testing.T) {
	api := newFakeAPI(task("job-1", "https://example.com/a"))
	fetcher := &blockingFetcher{started: make(chan struct{}, 1)}
	h := start(t, api, fetcher, 6)
	<-fetcher.started

	api.mu.Lock()
	api.cancelled["job-1"] = true
	api.mu.Unlock()
	deadline := time.Now().Add(waitTimeout)
	for {
		fetcher.mu.Lock()
		running := fetcher.running
		fetcher.mu.Unlock()
		if running == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("cancelled job kept running")
		}
		time.Sleep(5 * time.Millisecond)
	}
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if len(api.failures) != 0 || len(api.finished) != 0 {
		t.Errorf("cancelled job was failed %v or finished %v", api.failures, api.finished)
	}
	h.assertTempEmpty(t)
}

func TestRunsAtMostJobsAtOnce(t *testing.T) {
	var tasks []*cinemav1.DownloadTask
	for i := range 8 {
		tasks = append(tasks, task(string(rune('a'+i)), "https://example.com"))
	}
	api := newFakeAPI(tasks...)
	fetcher := &blockingFetcher{started: make(chan struct{}, 8)}
	h := start(t, api, fetcher, 6)
	for range 6 {
		<-fetcher.started
	}
	// Give the loop time to claim more than it should, if it would.
	time.Sleep(50 * time.Millisecond)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()
	fetcher.mu.Lock()
	defer fetcher.mu.Unlock()

	if fetcher.peak != 6 {
		t.Errorf("ran %d jobs at once, want 6", fetcher.peak)
	}
	if len(api.queue) != 2 {
		t.Errorf("claimed %d jobs, want 6", 8-len(api.queue))
	}
	if api.reports == 0 {
		t.Error("running jobs never reported progress")
	}
	h.assertTempEmpty(t)
}

// failFirst fails candidates whose link is "bad" and copies the local file for the rest.
type failFirst struct{ local fetch.LocalFile }

func (f failFirst) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, progress fetch.Progress) (string, error) {
	if task.GetLocation().GetHttpsUrl() == "bad" {
		return "", errors.New("source refused")
	}
	return f.local.Fetch(ctx, task, dir, progress)
}

func TestFailedCandidateMovesToNext(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "bad"))
	api.nextTasks["job-1"] = []*cinemav1.DownloadTask{task("job-1", "good")}
	h := start(t, api, failFirst{fetch.LocalFile{Path: path}}, 6)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.failures["job-1"]; len(got) != 1 || got[0] != "source refused" {
		t.Errorf("failures = %v", got)
	}
	if _, _, ok := h.gateway.Object(api.finished["job-1"]); !ok {
		t.Error("next candidate was not stored")
	}
}

func TestJobWithNoCandidatesLeftEnds(t *testing.T) {
	api := newFakeAPI(task("job-1", "https://example.com"))
	h := start(t, api, fetch.Unsupported{}, 6)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.failures["job-1"]; len(got) != 1 || got[0] != fetch.ErrNotImplemented.Error() {
		t.Errorf("failures = %v", got)
	}
	h.assertTempEmpty(t)
}
