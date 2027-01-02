package worker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"google.golang.org/protobuf/types/known/timestamppb"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	lumavaultv1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/api"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fakegateway"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
	"github.com/lumavault/lumavault/services/downloader/internal/vpn"
)

const (
	apiKey       = "lvk_abc_secret"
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
	// downloaded is the last byte count each job reported.
	downloaded map[string]uint64
	// finished holds the HLS video object each finish named.
	finished map[string]string
	// quality holds the stored quality each finish carried, and finishes the whole request.
	quality  map[string]*cinemav1.StoredQuality
	finishes map[string]*cinemav1.FinishDownloadJobRequest
	failures map[string][]string
	// winners holds each race winner reported. onWinner runs as each is reported, under mu.
	winners  map[string][]uint32
	onWinner func(jobID string)
	badAuth  int
	done     chan string
	// serving counts StartServingDownload calls per job, and stalled holds each job's last
	// reported stall flag.
	serving  map[string]int
	stalled  map[string]bool
	released []string
	// events logs, per job in call order, each change of reported step as "step:NAME" and each
	// race winner as "winner". racers holds the stats each winner report carried, choices the
	// file choices progress reports carried, and failSteps the step each failure reported.
	events    map[string][]string
	lastStep  map[string]cinemav1.DownloadStep
	racers    map[string][]*cinemav1.RacerStats
	choices   map[string][]*cinemav1.TorrentFileChoice
	failSteps map[string][]cinemav1.DownloadStep
	// stats holds the live stats each progress report carried, per job.
	stats map[string][]*cinemav1.DownloadJobStats
	// failKinds holds the kind each failure reported. A retryable failure requeues nothing and
	// ends the job, as the API puts it back in its own queue.
	failKinds map[string][]cinemav1.DownloadFailureKind
	// refuseFinish is how many FinishDownloadJob calls to fail as unavailable.
	refuseFinish int
	// duplicate answers every FinishDownloadJob as a file the title did not take.
	duplicate bool
	// claims counts ClaimDownloadJob calls that handed out a task.
	claims int
	// claimStatus is the downloader status the last claim carried, and statuses those each
	// progress report carried.
	claimStatus *cinemav1.DownloaderStatus
	statuses    []*cinemav1.DownloaderStatus
	// onPrepare runs, outside mu, before PrepareDownloadUpload answers.
	onPrepare func(jobID string)
	// refusePrepare is how many PrepareDownloadUpload calls to refuse for space.
	refusePrepare int
	// manifests holds the manifest hash each PrepareDownloadUpload call carried, per job.
	manifests map[string][]string
	// waits holds the error each WaitForStorage call carried, per job. The call at giveUpAfter
	// gives up when it is set; onWait runs, outside mu, before each call answers.
	waits       map[string][]string
	giveUpAfter int
	onWait      func(jobID string)
	// plan is what every PlanCopies call answers, and probed the video each job sent with it.
	plan   []*cinemav1.PlannedCopy
	probed map[string]*cinemav1.ProbedVideo
	// copyCalls lists every AddCopy and SkipCopy call as "add KIND" or "skip KIND REASON", and
	// copyObjects and copyJobs the object and job each AddCopy named. addErrs fails the next
	// AddCopy calls in turn, and refuseCopies refuses these kinds for space.
	copyCalls    []string
	copyObjects  []string
	copyJobs     []string
	addErrs      []error
	refuseCopies []cinemav1.CopyKind
	// copyReports holds the copy progress each job reported, without repeats. While dropReports is
	// set, every progress report fails. finishErrs fails the next FinishDownloadJob calls in turn.
	copyReports map[string][]string
	dropReports bool
	finishErrs  []error
	stereo      stereoState
}

func newFakeAPI(tasks ...*cinemav1.DownloadTask) *fakeAPI {
	return &fakeAPI{
		queue:      tasks,
		nextTasks:  map[string][]*cinemav1.DownloadTask{},
		cancelled:  map[string]bool{},
		downloaded: map[string]uint64{},
		finished:   map[string]string{},
		quality:    map[string]*cinemav1.StoredQuality{},
		finishes:   map[string]*cinemav1.FinishDownloadJobRequest{},
		failures:   map[string][]string{},
		winners:    map[string][]uint32{},
		done:       make(chan string, 16),
		serving:    map[string]int{},
		stalled:    map[string]bool{},
		events:     map[string][]string{},
		lastStep:   map[string]cinemav1.DownloadStep{},
		racers:     map[string][]*cinemav1.RacerStats{},
		choices:    map[string][]*cinemav1.TorrentFileChoice{},
		failSteps:  map[string][]cinemav1.DownloadStep{},
		stats:      map[string][]*cinemav1.DownloadJobStats{},
		failKinds:  map[string][]cinemav1.DownloadFailureKind{},
		waits:      map[string][]string{},
		manifests:  map[string][]string{},
		probed:     map[string]*cinemav1.ProbedVideo{},

		copyReports: map[string][]string{},
	}
}

// sawStep reports whether the job ever reported step.
func (a *fakeAPI) sawStep(jobID string, step cinemav1.DownloadStep) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Contains(a.events[jobID], "step:"+step.String())
}

func (a *fakeAPI) authed(ctx context.Context) error {
	info, ok := connect.CallInfoForServerContext(ctx)
	if ok && info.RequestHeader().Get(constants.APIKeyHeader) == apiKey && info.RequestHeader().Get(constants.AuthorizationHeader) == "" {
		return nil
	}
	a.mu.Lock()
	a.badAuth++
	a.mu.Unlock()
	return connect.NewError(connect.CodeUnauthenticated, "invalid API key")
}

func (a *fakeAPI) ClaimDownloadJob(ctx context.Context, req *cinemav1.ClaimDownloadJobRequest) (*cinemav1.ClaimDownloadJobResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.claimStatus = req.GetDownloader()
	for i, task := range a.queue {
		if req.GetAsapOnly() && task.GetMode() != cinemav1.RequestMode_REQUEST_MODE_ASAP {
			continue
		}
		a.queue = append(a.queue[:i], a.queue[i+1:]...)
		a.claims++
		return &cinemav1.ClaimDownloadJobResponse{Task: task}, nil
	}
	return &cinemav1.ClaimDownloadJobResponse{}, nil
}

func (a *fakeAPI) ReleaseDownloadJob(ctx context.Context, req *cinemav1.ReleaseDownloadJobRequest) (*cinemav1.ReleaseDownloadJobResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.released = append(a.released, req.GetJobId())
	a.mu.Unlock()
	return &cinemav1.ReleaseDownloadJobResponse{}, nil
}

func (a *fakeAPI) ReportDownloadProgress(ctx context.Context, req *cinemav1.ReportDownloadProgressRequest) (*cinemav1.ReportDownloadProgressResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.dropReports {
		return nil, connect.NewError(connect.CodeUnavailable, "restarting")
	}
	if c := req.GetCopy(); c != nil {
		seen := a.copyReports[req.GetJobId()]
		if line := fmt.Sprintf("%s %d%%", c.GetKind(), c.GetPercent()); !slices.Contains(seen, line) {
			a.copyReports[req.GetJobId()] = append(seen, line)
		}
	}
	a.reports++
	a.statuses = append(a.statuses, req.GetDownloader())
	a.downloaded[req.GetJobId()] = req.GetDownloadedBytes()
	a.stalled[req.GetJobId()] = req.GetStalled()
	if id := req.GetJobId(); req.GetStep() != a.lastStep[id] {
		a.lastStep[id] = req.GetStep()
		a.events[id] = append(a.events[id], "step:"+req.GetStep().String())
	}
	if req.GetStats() != nil {
		a.stats[req.GetJobId()] = append(a.stats[req.GetJobId()], req.GetStats())
	}
	if req.GetFileChoice() != nil {
		a.choices[req.GetJobId()] = append(a.choices[req.GetJobId()], req.GetFileChoice())
	}
	return &cinemav1.ReportDownloadProgressResponse{
		LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute)),
		Cancelled:      a.cancelled[req.GetJobId()],
	}, nil
}

func (a *fakeAPI) ReportRaceWinner(ctx context.Context, req *cinemav1.ReportRaceWinnerRequest) (*cinemav1.ReportRaceWinnerResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.winners[req.GetJobId()] = append(a.winners[req.GetJobId()], req.GetCandidateIndex())
	a.racers[req.GetJobId()] = req.GetRacers()
	a.events[req.GetJobId()] = append(a.events[req.GetJobId()], "winner")
	if a.onWinner != nil {
		a.onWinner(req.GetJobId())
	}
	return &cinemav1.ReportRaceWinnerResponse{LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute))}, nil
}

func (a *fakeAPI) PrepareDownloadUpload(ctx context.Context, req *cinemav1.PrepareDownloadUploadRequest) (*cinemav1.PrepareDownloadUploadResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	if req.GetSizeBytes() == 0 {
		return nil, connect.NewError(connect.CodeInvalidArgument, "size_bytes is required")
	}
	if req.GetManifestHash() == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, "manifest_hash is required")
	}
	if a.onPrepare != nil {
		a.onPrepare(req.GetJobId())
	}
	a.mu.Lock()
	a.manifests[req.GetJobId()] = append(a.manifests[req.GetJobId()], req.GetManifestHash())
	refuse := a.refusePrepare > 0 || slices.Contains(a.refuseCopies, req.GetCopyKind())
	if a.refusePrepare > 0 {
		a.refusePrepare--
	}
	a.mu.Unlock()
	if refuse {
		return nil, connect.NewError(connect.CodeResourceExhausted, "cinema library is full")
	}
	return &cinemav1.PrepareDownloadUploadResponse{UploadTicket: uploadTicket}, nil
}

// WaitForStorage asks the worker to try again shortly, or gives up at giveUpAfter.
func (a *fakeAPI) WaitForStorage(ctx context.Context, req *cinemav1.WaitForStorageRequest) (*cinemav1.WaitForStorageResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	id := req.GetJobId()
	a.mu.Lock()
	a.waits[id] = append(a.waits[id], req.GetError())
	giveUp := a.giveUpAfter > 0 && len(a.waits[id]) >= a.giveUpAfter
	onWait := a.onWait
	a.mu.Unlock()
	if onWait != nil {
		onWait(id)
	}
	if giveUp {
		a.done <- id
		return &cinemav1.WaitForStorageResponse{GaveUp: true}, nil
	}
	return &cinemav1.WaitForStorageResponse{RetryAt: timestamppb.New(time.Now().Add(20 * time.Millisecond))}, nil
}

func (a *fakeAPI) FinishDownloadJob(ctx context.Context, req *cinemav1.FinishDownloadJobRequest) (*cinemav1.FinishDownloadJobResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	if a.refuseFinish > 0 {
		a.refuseFinish--
		a.mu.Unlock()
		return nil, connect.NewError(connect.CodeUnavailable, "database restarting")
	}
	if len(a.finishErrs) > 0 {
		err := a.finishErrs[0]
		a.finishErrs = a.finishErrs[1:]
		a.mu.Unlock()
		return nil, err
	}
	a.finished[req.GetJobId()] = req.GetHlsVideoObjectId()
	a.quality[req.GetJobId()] = req.GetQuality()
	a.finishes[req.GetJobId()] = req
	a.mu.Unlock()
	a.done <- req.GetJobId()
	return &cinemav1.FinishDownloadJobResponse{MediaFileId: "file-" + req.GetJobId(), Duplicate: a.duplicate}, nil
}

func (a *fakeAPI) FailDownloadJob(ctx context.Context, req *cinemav1.FailDownloadJobRequest) (*cinemav1.FailDownloadJobResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	id := req.GetJobId()
	a.failures[id] = append(a.failures[id], req.GetError())
	a.failSteps[id] = append(a.failSteps[id], req.GetStep())
	a.failKinds[id] = append(a.failKinds[id], req.GetKind())
	delete(a.lastStep, id)
	if req.GetKind() == cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RETRYABLE {
		a.done <- id
		return &cinemav1.FailDownloadJobResponse{}, nil
	}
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
	worker  *Worker
	api     *fakeAPI
	gateway *fakegateway.Gateway
	dir     string
	stop    context.CancelFunc
	stopped chan struct{}
}

// copyConverter stands in for ffmpeg by copying the source unchanged as the HLS video piece, and
// writing one audio piece for copyAudio.
type copyConverter struct{}

func (copyConverter) Convert(ctx context.Context, src, dir, _ string) (convert.HLS, error) {
	convert.EnterStage(ctx, convert.StageEncoding)
	convert.EnterStage(ctx, convert.StageAudio)
	return writeHLS(src, dir, []convert.AudioTrack{copyAudio})
}

// writeHLS writes src as the video piece and one audio piece per track into dir, as Convert
// does.
func writeHLS(src, dir string, tracks []convert.AudioTrack) (convert.HLS, error) {
	data, err := os.ReadFile(src)
	if err != nil {
		return convert.HLS{}, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return convert.HLS{}, err
	}
	out := convert.HLS{VideoPath: filepath.Join(dir, "video.mp4")}
	if err := os.WriteFile(out.VideoPath, data, 0o600); err != nil {
		return convert.HLS{}, err
	}
	for _, track := range tracks {
		track.Path = filepath.Join(dir, "audio."+strconv.Itoa(track.StreamIndex)+".mp4")
		if err := os.WriteFile(track.Path, []byte("audio "+track.Language), 0o600); err != nil {
			return convert.HLS{}, err
		}
		// Like the real rule, every track that is not AAC gets an AAC fallback.
		if track.Codec != "aac" {
			track.FallbackPath = filepath.Join(dir, "audio."+strconv.Itoa(track.StreamIndex)+".aac.mp4")
			if err := os.WriteFile(track.FallbackPath, []byte("fallback "+track.Language), 0o600); err != nil {
				return convert.HLS{}, err
			}
		}
		out.Tracks = append(out.Tracks, track)
	}
	return out, nil
}

func (copyConverter) Subtitles(context.Context, string, string) ([]convert.Subtitle, error) {
	return nil, nil
}

// copyQuality is what copyConverter reports every file probes as: a 2-hour 1080p H.264 copy.
var copyQuality = convert.Quality{Width: 1920, Height: 800, Codec: "h264", Duration: 2 * time.Hour, SizeBytes: 8 << 30}

func (copyConverter) Quality(context.Context, convert.HLS) (convert.Quality, error) {
	return copyQuality, nil
}

// copyAudio is the one audio track copyConverter reports every file holds.
var copyAudio = convert.AudioTrack{StreamIndex: 1, Language: "en", Codec: "aac", Channels: 2, Default: true}

func (copyConverter) Queue() convert.Queue {
	return convert.Queue{}
}

func (copyConverter) StartCopies(context.Context, string, string, []convert.Copy) (*convert.Copies, error) {
	return nil, errors.New("copyConverter makes no quality copies")
}

// StereoFallback copies the stored track after a word that tells the two apart.
func (copyConverter) StereoFallback(_ context.Context, src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, append([]byte("stereo "), data...), 0o600)
}

// subtitleConverter copies the source and writes the given subtitle tracks into dir, then
// reports err as some tracks having failed.
type subtitleConverter struct {
	copyConverter
	tracks []convert.Subtitle
	err    error
}

func (c subtitleConverter) Subtitles(_ context.Context, _, dir string) ([]convert.Subtitle, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	var out []convert.Subtitle
	for i, sub := range c.tracks {
		sub.Path = filepath.Join(dir, strconv.Itoa(i)+".vtt")
		if err := os.WriteFile(sub.Path, []byte("WEBVTT\n"), 0o600); err != nil {
			return nil, err
		}
		out = append(out, sub)
	}
	return out, c.err
}

// fakeAttacher records each subtitle attached, failing every one when err is set. When gate is
// set, each attach waits for it to close, or fails once its context ends.
type fakeAttacher struct {
	mu       sync.Mutex
	attached map[string][]convert.Subtitle
	err      error
	calls    chan struct{}
	gate     chan struct{}
}

func newFakeAttacher(err error) *fakeAttacher {
	return &fakeAttacher{attached: map[string][]convert.Subtitle{}, err: err, calls: make(chan struct{}, 16)}
}

func (f *fakeAttacher) Attach(ctx context.Context, mediaFileID string, sub convert.Subtitle) error {
	defer func() { f.calls <- struct{}{} }()
	if f.gate != nil {
		select {
		case <-f.gate:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if _, err := os.Stat(sub.Path); err != nil {
		return err
	}
	if f.err != nil {
		return f.err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.attached[mediaFileID] = append(f.attached[mediaFileID], sub)
	return nil
}

func (f *fakeAttacher) waitCalls(t *testing.T, want int) {
	t.Helper()
	for range want {
		select {
		case <-f.calls:
		case <-time.After(waitTimeout):
			t.Fatal("timed out waiting for subtitles to be attached")
		}
	}
}

// localFetcher copies one local file into the job's folder for every candidate.
type localFetcher struct{ path string }

func (l localFetcher) Fetch(ctx context.Context, _ *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	data, err := os.ReadFile(l.path)
	if err != nil {
		return "", err
	}
	if err := space.Reserve(ctx, uint64(len(data))); err != nil {
		return "", err
	}
	report.Progress(uint64(len(data)), uint64(len(data)))
	dst := filepath.Join(dir, filepath.Base(l.path))
	return dst, os.WriteFile(dst, data, 0o600)
}

type options struct {
	converter    Converter
	subtitles    SubtitleAttacher
	dir          string
	tunnel       Tunnel
	raceWindow   time.Duration
	playNowStall time.Duration
	relay        Relay
	gateway      *fakegateway.Gateway
	retryBackoff time.Duration
	// progressInterval defaults to 10ms.
	progressInterval time.Duration
	// finishRetryDelays defaults to none, so a refused finish fails the attempt at once.
	finishRetryDelays []time.Duration
	// log defaults to discarding every line.
	log *slog.Logger
	// startCopies stands in for the converter's, and copyBudget for the copy queue's budget.
	startCopies func(ctx context.Context, video, dir string, copies []convert.Copy) (copyRun, error)
	copyBudget  uint64
	// uploader wraps the real one, so a test can fail an upload.
	uploader func(Uploader) Uploader
}

// fakeTunnel is up until set down, and leaves through exit while up.
type fakeTunnel struct {
	down atomic.Bool
	exit atomic.Pointer[vpn.Exit]
}

func (f *fakeTunnel) Exit() vpn.Exit {
	if e := f.exit.Load(); e != nil && !f.down.Load() {
		return *e
	}
	return vpn.Exit{}
}

func (f *fakeTunnel) Check(context.Context) error {
	if f.down.Load() {
		return errors.New("tunnel down")
	}
	return nil
}

// start runs a Worker against the fake API and a fake Gateway until the test ends.
func start(t *testing.T, fake *fakeAPI, fetcher fetch.Fetcher, jobs int, opts ...options) *harness {
	t.Helper()
	opt := options{converter: copyConverter{}}
	if len(opts) > 0 {
		opt = opts[0]
	}
	if opt.converter == nil {
		opt.converter = copyConverter{}
	}
	if opt.dir == "" {
		opt.dir = t.TempDir()
	}
	if opt.tunnel == nil {
		opt.tunnel = &fakeTunnel{}
	}
	if opt.subtitles == nil {
		opt.subtitles = newFakeAttacher(nil)
	}
	if opt.log == nil {
		opt.log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	server := connect.NewServer()
	cinemav1connect.RegisterCinemaSourcesServiceHandler(server, fake)
	mux := http.NewServeMux()
	connecthttp.Mount(mux, server)
	apiSrv := httptest.NewServer(http.StripPrefix(constants.RPCPrefix, mux))
	t.Cleanup(apiSrv.Close)
	gw := opt.gateway
	if gw == nil {
		gw = fakegateway.New(uploadTicket)
	}
	t.Cleanup(gw.Server.Close)

	client := api.New(apiSrv.Client(), apiSrv.URL, apiKey)
	storage := lumavaultv1connect.NewStorageServiceClient(connect.NewClient(
		connecthttp.NewTransport(gw.Server.Client(), gw.Server.URL)))
	dir := opt.dir
	if opt.finishRetryDelays == nil {
		opt.finishRetryDelays = []time.Duration{}
	}
	if opt.progressInterval == 0 {
		opt.progressInterval = 10 * time.Millisecond
	}
	w := New(client, upload.New(storage, gw.Server.Client(), gw.Server.URL), fetcher, opt.converter, opt.subtitles, opt.tunnel, Config{
		Jobs: jobs, Dir: dir, PollInterval: 10 * time.Millisecond, ProgressInterval: opt.progressInterval, CheckInterval: 10 * time.Millisecond,
		RaceWindow: opt.raceWindow, PlayNowStallTimeout: opt.playNowStall,
		RetryBackoff: opt.retryBackoff, RetryBackoffMax: opt.retryBackoff,
		FinishRetryDelays:  opt.finishRetryDelays,
		StereoPollInterval: 10 * time.Millisecond,
		Relay:              opt.relay,
	}, opt.log)
	w.disk = fakeDisk(1 << 30)
	if opt.startCopies != nil {
		w.startCopies = opt.startCopies
	}
	if opt.uploader != nil {
		w.uploader = opt.uploader(w.uploader)
	}
	if opt.copyBudget > 0 {
		w.copies.budget = opt.copyBudget
	}

	ctx, cancel := context.WithCancel(context.Background())
	h := &harness{worker: w, api: fake, gateway: gw, dir: dir, stop: cancel, stopped: make(chan struct{})}
	go func() {
		w.Run(ctx)
		close(h.stopped)
	}()
	t.Cleanup(h.shutdown)
	return h
}

// manifestOf is the manifest hash of a commit, which its upload ticket must be bound to.
func manifestOf(c *lumavaultv1.CommitObjectRequest) string {
	return upload.Plan{
		SizeBytes: int64(c.GetSizeBytes()), ChunkSizeBytes: int64(c.GetChunkSizeBytes()), ChunkHashes: c.GetChunkHashes(),
	}.ManifestHash()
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

// storedCodecs probes a finished job's stored video piece and audio pieces, in that order.
func (h *harness) storedCodecs(t *testing.T, finish *cinemav1.FinishDownloadJobRequest) []string {
	t.Helper()
	ids := []string{finish.GetHlsVideoObjectId()}
	for _, track := range finish.GetAudioTracks() {
		ids = append(ids, track.GetObjectId())
	}
	var codecs []string
	for _, id := range ids {
		_, stored, ok := h.gateway.Object(id)
		if !ok {
			t.Fatalf("object %q was not stored", id)
		}
		out := filepath.Join(t.TempDir(), "stored.mp4")
		if err := os.WriteFile(out, stored, 0o600); err != nil {
			t.Fatal(err)
		}
		streams, err := convert.Probe(context.Background(), out)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range streams {
			codecs = append(codecs, s.Codec)
		}
	}
	return codecs
}

func TestConvertedNameIsOneTheAPITakes(t *testing.T) {
	long := strings.Repeat("é", 125)
	for src, want := range map[string]string{
		"/tmp/Movie.2160p.mkv":    "Movie.2160p.mp4",
		"/tmp/.mkv":               "video.mp4",
		"/tmp/ Show\\S01E02 .mkv": "Show_S01E02.mp4",
		// The longest name that fits in 255 bytes, then one whose last character the cut splits.
		"/tmp/a" + long + ".ts": "a" + long + ".mp4",
		"/tmp/é" + long + ".m":  long + ".mp4",
	} {
		if got := convertedName(src); got != want {
			t.Errorf("convertedName(%q) = %q, want %q", src, got, want)
		}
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
	h := start(t, api, localFetcher{path}, 6)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	objectID := api.finished["job-1"]
	obj, stored, ok := h.gateway.Object(objectID)
	if !ok {
		t.Fatalf("finished with object %q, which the Gateway does not have", objectID)
	}
	if !bytes.Equal(stored, data) || obj.GetMimeType() != "video/mp4" {
		t.Errorf("stored %d bytes (%s), want the local file", len(stored), obj.GetMimeType())
	}
	finish := api.finishes["job-1"]
	if finish.GetFilename() != "movie.mp4" {
		t.Errorf("finished with a file named %q, want movie.mp4", finish.GetFilename())
	}
	// One ticket each for the HLS video piece and its one audio piece.
	var want []string
	for _, id := range []string{objectID, finish.GetAudioTracks()[0].GetObjectId()} {
		piece, _, ok := h.gateway.Object(id)
		if !ok {
			t.Fatalf("object %q was not stored", id)
		}
		want = append(want, manifestOf(piece))
	}
	if !slices.Equal(api.manifests["job-1"], want) {
		t.Errorf("ticket requests carried manifests %v, want the committed ones %v", api.manifests["job-1"], want)
	}
	if api.badAuth != 0 {
		t.Errorf("%d calls arrived without the API key", api.badAuth)
	}
	h.assertTempEmpty(t)
}

func TestFinishedJobAttachesItsSubtitles(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	attacher := newFakeAttacher(nil)
	tracks := []convert.Subtitle{{Language: "en", Default: true}, {Language: "fr", Label: "Signs"}}
	h := start(t, api, localFetcher{path}, 1, options{
		converter: subtitleConverter{tracks: tracks, err: errors.New("one picture track skipped")},
		subtitles: attacher,
	})
	h.waitDone(t, 1)
	attacher.waitCalls(t, len(tracks))
	h.shutdown()

	got := attacher.attached["file-job-1"]
	if len(got) != len(tracks) {
		t.Fatalf("attached %d tracks to the media file, want %d", len(got), len(tracks))
	}
	for i := range got {
		got[i].Path = ""
		if got[i] != tracks[i] {
			t.Errorf("track %d = %+v, want %+v", i, got[i], tracks[i])
		}
	}
	h.assertTempEmpty(t)
}

func TestDuplicateFinishAttachesNoSubtitles(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	api.duplicate = true
	attacher := newFakeAttacher(nil)
	h := start(t, api, localFetcher{path}, 1, options{
		converter: subtitleConverter{tracks: []convert.Subtitle{{Language: "en"}}},
		subtitles: attacher,
	})
	h.waitDone(t, 1)
	h.shutdown()

	if got := len(attacher.attached); got != 0 {
		t.Errorf("attached subtitles to %d media files, want none", got)
	}
	h.assertTempEmpty(t)
}

func TestShutdownRightAfterFinishStillAttachesSubtitles(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	attacher := newFakeAttacher(nil)
	attacher.gate = make(chan struct{})
	tracks := []convert.Subtitle{{Language: "en"}, {Language: "fr"}}
	h := start(t, api, localFetcher{path}, 1, options{
		converter: subtitleConverter{tracks: tracks},
		subtitles: attacher,
	})
	h.waitDone(t, 1)
	h.stop()
	// Let shutdown reach the job before the attaches go through.
	time.Sleep(20 * time.Millisecond)
	close(attacher.gate)
	<-h.stopped

	attacher.mu.Lock()
	defer attacher.mu.Unlock()
	if got := len(attacher.attached["file-job-1"]); got != len(tracks) {
		t.Errorf("attached %d tracks after shutdown, want %d", got, len(tracks))
	}
}

func TestShutdownReleasesRunningJobs(t *testing.T) {
	api := newFakeAPI(task("job-1", "https://example.com/a"), task("job-2", "https://example.com/b"))
	fetcher := &blockingFetcher{started: make(chan struct{}, 2)}
	h := start(t, api, fetcher, 2)
	<-fetcher.started
	<-fetcher.started
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	released := slices.Sorted(slices.Values(api.released))
	if !slices.Equal(released, []string{"job-1", "job-2"}) {
		t.Errorf("released = %v, want both running jobs", released)
	}
	if len(api.failures) != 0 {
		t.Errorf("shutdown failed jobs: %v", api.failures)
	}
	h.assertTempEmpty(t)
}

func TestFailedSubtitleLeavesTheJobFinished(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	attacher := newFakeAttacher(errors.New("gateway down"))
	h := start(t, api, localFetcher{path}, 1, options{
		converter: subtitleConverter{tracks: []convert.Subtitle{{Language: "en"}}},
		subtitles: attacher,
	})
	h.waitDone(t, 1)
	attacher.waitCalls(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if _, _, ok := h.gateway.Object(api.finished["job-1"]); !ok {
		t.Error("job did not finish with its stored file")
	}
	if len(api.failures["job-1"]) != 0 {
		t.Errorf("job failed: %v", api.failures["job-1"])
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

func (b *blockingFetcher) Fetch(ctx context.Context, _ *cinemav1.DownloadTask, dir string, _ fetch.Space, report fetch.Reporter) (string, error) {
	if err := os.WriteFile(filepath.Join(dir, "partial"), []byte("x"), 0o600); err != nil {
		return "", err
	}
	report.Progress(1, 10)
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

func TestClaimsNothingWhileTunnelIsDown(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	tunnel := &fakeTunnel{}
	tunnel.down.Store(true)
	h := start(t, api, localFetcher{path}, 1, options{tunnel: tunnel})

	time.Sleep(100 * time.Millisecond)
	api.mu.Lock()
	queued := len(api.queue)
	api.mu.Unlock()
	if queued != 1 {
		t.Fatalf("claimed a job while the tunnel was down")
	}

	tunnel.down.Store(false)
	h.waitDone(t, 1)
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
type failFirst struct{ local localFetcher }

func (f failFirst) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	if task.GetLocation().GetHttpsUrl() == "bad" {
		return "", errors.New("source refused")
	}
	return f.local.Fetch(ctx, task, dir, space, report)
}

func TestFailedCandidateMovesToNext(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "bad"))
	api.nextTasks["job-1"] = []*cinemav1.DownloadTask{task("job-1", "good")}
	h := start(t, api, failFirst{localFetcher{path}}, 6)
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

func TestRunDeletesLeftoversFromACrash(t *testing.T) {
	dir := t.TempDir()
	left := filepath.Join(dir, "old-job", constants.SourceDirName)
	if err := os.MkdirAll(left, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(left, "movie.mkv"), []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := start(t, newFakeAPI(), fetch.Unsupported{}, 1, options{dir: dir})
	deadline := time.Now().Add(waitTimeout)
	for {
		if entries, _ := os.ReadDir(dir); len(entries) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("leftover temp files were not deleted on startup")
		}
		time.Sleep(5 * time.Millisecond)
	}
	h.shutdown()
}

// TestHTTPSJobEndsWithHLSPieces runs a job end to end: a local HTTPS server serves an MKV that
// browsers cannot play, and the Gateway ends up with an H.264 video piece and an AC-3 audio piece.
func TestHTTPSJobEndsWithHLSPieces(t *testing.T) {
	if err := convert.CheckTools(); err != nil {
		t.Skipf("skipping: %v (install ffmpeg to run the end-to-end conversion test)", err)
	}
	src := filepath.Join(t.TempDir(), "movie.mkv")
	gen := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10",
		"-f", "lavfi", "-i", "sine=duration=1", "-c:v", "mpeg4", "-c:a", "ac3", src)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	files := http.NewServeMux()
	files.HandleFunc("/films/movie.mkv", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, src) })
	files.Handle("/go", http.RedirectHandler("/films/movie.mkv", http.StatusFound))
	srv := httptest.NewTLSServer(files)
	defer srv.Close()

	guard, err := netguard.New([]string{"127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	fetcher := fetch.ByLocation{
		HTTPS:   fetch.HTTPS{Client: guard.Client(srv.Client().Transport.(*http.Transport))},
		Torrent: fetch.Unsupported{},
	}
	api := newFakeAPI(task("job-1", srv.URL+"/go"))
	h := start(t, api, fetcher, 6, options{converter: convert.New(1)})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if f := api.failures["job-1"]; len(f) != 0 {
		t.Fatalf("job failed: %v", f)
	}
	if name := api.finishes["job-1"].GetFilename(); name != "movie.mp4" {
		t.Errorf("stored %s, want movie.mp4", name)
	}
	codecs := h.storedCodecs(t, api.finishes["job-1"])
	if !slices.Equal(codecs, []string{"h264", "ac3"}) {
		t.Errorf("stored codecs %v, want h264 and ac3", codecs)
	}
	h.assertTempEmpty(t)
}

func TestHTTPSJobToPrivateAddressFails(t *testing.T) {
	srv := httptest.NewTLSServer(http.NotFoundHandler())
	defer srv.Close()
	guard, err := netguard.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	fetcher := fetch.HTTPS{Client: guard.Client(srv.Client().Transport.(*http.Transport))}
	api := newFakeAPI(withSize(task("job-1", srv.URL+"/movie.mkv"), 10))
	h := start(t, api, fetcher, 1)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if f := api.failures["job-1"]; len(f) != 1 || !strings.Contains(f[0], netguard.ErrBlocked.Error()) {
		t.Errorf("failures = %v, want the private address refused", f)
	}
	h.assertTempEmpty(t)
}

func withSize(t *cinemav1.DownloadTask, n uint64) *cinemav1.DownloadTask {
	t.SizeBytes = &n
	return t
}

func TestPreemptsWhenReadyForPlayNow(t *testing.T) {
	path, _ := localFile(t, 128)
	bgStarted := make(chan struct{})
	fetcher := fetchFunc(func(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
		if task.GetJobId() == "bg-1" {
			close(bgStarted)
			<-ctx.Done()
			return "", context.Cause(ctx)
		}
		return localFetcher{path}.Fetch(ctx, task, dir, space, report)
	})
	api := newFakeAPI(task("bg-1", "https://example.com/bg.mp4"))
	h := start(t, api, fetcher, 1)
	<-bgStarted

	api.mu.Lock()
	api.queue = append(api.queue, asap(task("play-1", "https://example.com/play.mp4")))
	api.mu.Unlock()

	h.waitDone(t, 1)
	h.shutdown()

	api.mu.Lock()
	defer api.mu.Unlock()
	if api.finished["play-1"] == "" {
		t.Fatal("Play now job did not finish after preempting When ready job")
	}
	if !slices.Contains(api.released, "bg-1") {
		t.Errorf("released = %v, want bg-1", api.released)
	}
	if len(api.failures["bg-1"]) != 0 {
		t.Errorf("preempted job should not be failed: %v", api.failures["bg-1"])
	}
}

type fetchFunc func(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error)

func (f fetchFunc) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	return f(ctx, task, dir, space, report)
}

func TestFailureReportsReleaseKind(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "bad"))
	api.nextTasks["job-1"] = []*cinemav1.DownloadTask{task("job-1", "good")}
	h := start(t, api, failFirst{localFetcher{path}}, 1)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := []cinemav1.DownloadFailureKind{cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RELEASE}
	if got := api.failKinds["job-1"]; !slices.Equal(got, want) {
		t.Errorf("kinds = %v, want %v", got, want)
	}
}

// tooLarge fails every candidate as too large for the temp disk.
type tooLarge struct{}

func (tooLarge) Fetch(context.Context, *cinemav1.DownloadTask, string, fetch.Space, fetch.Reporter) (string, error) {
	return "", fmt.Errorf("reserve: %w", tempdisk.ErrTooLarge)
}

func TestTooLargeCandidateIsSkipped(t *testing.T) {
	api := newFakeAPI(task("job-1", "https://example.com/huge"))
	h := start(t, api, tooLarge{}, 1)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := []cinemav1.DownloadFailureKind{cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_SKIPPED}
	if got := api.failKinds["job-1"]; !slices.Equal(got, want) {
		t.Errorf("kinds = %v, want %v", got, want)
	}
}

func TestFinishErrorRequeuesAndPausesClaims(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "good"), task("job-2", "good"))
	api.refuseFinish = 1
	h := start(t, api, localFetcher{path}, 1, options{retryBackoff: time.Hour})
	h.waitDone(t, 1)
	// Give the claim loop several polls to pick up job-2 if it were not paused.
	time.Sleep(100 * time.Millisecond)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := []cinemav1.DownloadFailureKind{cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RETRYABLE}
	if got := api.failKinds["job-1"]; !slices.Equal(got, want) {
		t.Errorf("kinds = %v, want %v", got, want)
	}
	if api.claims != 1 {
		t.Errorf("claims = %d, want 1 while paused", api.claims)
	}
}

func TestFinishErrorPauseEnds(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "good"), task("job-2", "good"))
	api.refuseFinish = 1
	h := start(t, api, localFetcher{path}, 1, options{retryBackoff: 20 * time.Millisecond})
	h.waitDone(t, 2)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if _, ok := api.finished["job-2"]; !ok {
		t.Error("job-2 was not claimed after the pause")
	}
}

func TestFinishRetriesPassingFailure(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "good"))
	api.refuseFinish = 2
	h := start(t, api, localFetcher{path}, 1, options{finishRetryDelays: []time.Duration{0, 0}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if _, ok := api.finished["job-1"]; !ok {
		t.Error("job-1 did not finish after the refusals passed")
	}
	if got := api.failKinds["job-1"]; len(got) != 0 {
		t.Errorf("kinds = %v, want no failure", got)
	}
}

// dropsTunnel takes the tunnel down, then fails the fetch the way a dead connection does.
type dropsTunnel struct{ tunnel *fakeTunnel }

func (f dropsTunnel) Fetch(context.Context, *cinemav1.DownloadTask, string, fetch.Space, fetch.Reporter) (string, error) {
	f.tunnel.down.Store(true)
	return "", errors.New("connection reset by peer")
}

func TestFailureWithVPNDownIsRetryable(t *testing.T) {
	tunnel := &fakeTunnel{}
	api := newFakeAPI(task("job-1", "https://example.com/movie"))
	h := start(t, api, dropsTunnel{tunnel}, 1, options{tunnel: tunnel})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := []cinemav1.DownloadFailureKind{cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RETRYABLE}
	if got := api.failKinds["job-1"]; !slices.Equal(got, want) {
		t.Errorf("kinds = %v, want %v", got, want)
	}
}
