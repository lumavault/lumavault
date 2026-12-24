package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"connectrpc.com/connect/v2"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
)

const (
	kind720 = cinemav1.CopyKind_COPY_KIND_H264_720P
	kind480 = cinemav1.CopyKind_COPY_KIND_H264_480P

	hdr1080 = cinemav1.CopyKind_COPY_KIND_HEVC_1080P
	hdr720  = cinemav1.CopyKind_COPY_KIND_HEVC_720P
	hdr4K   = cinemav1.CopyKind_COPY_KIND_HEVC_4K
)

func (a *fakeAPI) PlanCopies(ctx context.Context, req *cinemav1.PlanCopiesRequest) (*cinemav1.PlanCopiesResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.probed[req.GetJobId()] = req.GetVideo()
	return &cinemav1.PlanCopiesResponse{Copies: a.plan}, nil
}

func (a *fakeAPI) AddCopy(ctx context.Context, req *cinemav1.AddCopyRequest) (*cinemav1.AddCopyResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.addErrs) > 0 {
		err := a.addErrs[0]
		a.addErrs = a.addErrs[1:]
		return nil, err
	}
	if a.finished[req.GetJobId()] == "" || req.GetLeaseToken() != "lease-"+req.GetJobId() {
		return nil, connect.NewError(connect.CodeFailedPrecondition, "the job did not finish under this lease")
	}
	a.copyCalls = append(a.copyCalls, "add "+req.GetKind().String())
	a.copyObjects = append(a.copyObjects, req.GetObjectId())
	a.copyJobs = append(a.copyJobs, req.GetJobId())
	return &cinemav1.AddCopyResponse{}, nil
}

func (a *fakeAPI) SkipCopy(ctx context.Context, req *cinemav1.SkipCopyRequest) (*cinemav1.SkipCopyResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.copyCalls = append(a.copyCalls, "skip "+req.GetKind().String()+" "+req.GetReason().String())
	return &cinemav1.SkipCopyResponse{}, nil
}

func (a *fakeAPI) calls() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.copyCalls)
}

// waitCalls waits for as many copy calls as want lists and checks them.
func (a *fakeAPI) waitCalls(t *testing.T, want ...string) {
	t.Helper()
	waitFor(t, "the copy calls", func() bool { return len(a.calls()) >= len(want) })
	if got := a.calls(); !slices.Equal(got, want) {
		t.Errorf("copy calls = %q, want %q", got, want)
	}
}

// waitQueued waits for a status with no job running, one title's copies running and one's waiting.
func (a *fakeAPI) waitQueued(t *testing.T) {
	t.Helper()
	waitFor(t, "one title's copies running and one's waiting", func() bool {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.claimStatus.GetSlotsInUse() != 0 {
			return false
		}
		steps := map[cinemav1.CopyQueueStep]int{}
		for _, e := range a.claimStatus.GetCopyQueue() {
			steps[e.GetStep()]++
		}
		return steps[cinemav1.CopyQueueStep_COPY_QUEUE_STEP_ENCODING] == 1 && steps[cinemav1.CopyQueueStep_COPY_QUEUE_STEP_WAITING] == 1
	})
}

// copyQueue describes the copy queue of the latest claim's status, a title a line.
func (a *fakeAPI) copyQueue() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	var lines []string
	for _, e := range a.claimStatus.GetCopyQueue() {
		line := e.GetJobId() + " " + strings.TrimPrefix(e.GetStep().String(), "COPY_QUEUE_STEP_") + ": " + describeFiles(e.GetFiles())
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

func (a *fakeAPI) waitCopyQueue(t *testing.T, want ...string) {
	t.Helper()
	deadline := time.Now().Add(waitTimeout)
	for a.copyQueue() != strings.Join(want, "\n") {
		if time.Now().After(deadline) {
			t.Fatalf("copy queue = %q, want %q", a.copyQueue(), want)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func plannedCopy(kind cinemav1.CopyKind, width, height uint32) *cinemav1.PlannedCopy {
	return &cinemav1.PlannedCopy{
		Kind: kind, Codec: cinemav1.VideoCodec_VIDEO_CODEC_H264, Width: width, Height: height,
		AverageBitrate: 800_000, MaxBitrate: 1_600_000, ToneMap: cinemav1.ToneMap_TONE_MAP_NONE,
	}
}

// copyAPI plans a 720p and a 480p copy for every title.
func copyAPI(tasks ...*cinemav1.DownloadTask) *fakeAPI {
	api := newFakeAPI(tasks...)
	api.plan = []*cinemav1.PlannedCopy{plannedCopy(kind720, 1280, 720), plannedCopy(kind480, 854, 480)}
	return api
}

// hdrCopyAPI plans the copies of a 4K HDR remux for every title.
func hdrCopyAPI(tasks ...*cinemav1.DownloadTask) *fakeAPI {
	api := copyAPI(tasks...)
	for _, c := range []*cinemav1.PlannedCopy{plannedCopy(hdr1080, 1920, 1080), plannedCopy(hdr720, 1280, 720), plannedCopy(hdr4K, 3840, 2160)} {
		c.Codec = cinemav1.VideoCodec_VIDEO_CODEC_HEVC
		api.plan = append(api.plan, c)
	}
	return api
}

// shortConverter probes every file as 10 seconds long, so its copies need 4 MB of scratch.
type shortConverter struct{ copyConverter }

func (shortConverter) Quality(context.Context, convert.HLS) (convert.Quality, error) {
	return convert.Quality{Width: 1920, DisplayWidth: 1920, Height: 1080, Codec: "h264", Duration: 10 * time.Second, SizeBytes: 1000, VideoBytes: 1000}, nil
}

// fakeEncoder makes copies of two chunks each. Every chunk first tells the encoder's stage, then
// waits for a token on gate when it is set, then fails with the next of errs.
type fakeEncoder struct {
	gate chan struct{}
	// noGPU refuses HEVC copies, as the converter does without a working GPU.
	noGPU bool

	mu     sync.Mutex
	errs   []error
	starts int
	// runs lists the files each run makes.
	runs []string
}

type fakeRun struct {
	enc    *fakeEncoder
	dir    string
	copies []convert.Copy
	chunks int
}

func (f *fakeEncoder) start(_ context.Context, video, dir string, copies []convert.Copy) (copyRun, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.starts++
	if copies[0].HEVC && f.noGPU {
		return nil, convert.ErrNeedsGPU
	}
	var files []string
	for _, c := range copies {
		files = append(files, convert.CopyFileName(c))
	}
	f.runs = append(f.runs, strings.Join(files, " "))
	if _, err := os.Stat(video); err != nil {
		return nil, err
	}
	return &fakeRun{enc: f, dir: dir, copies: copies}, nil
}

func (f *fakeEncoder) started() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.starts
}

func (r *fakeRun) EncodeNext(ctx context.Context) error {
	if convert.PriorityOf(ctx) < convert.PriorityNewCopy {
		return errors.New("copies must wait behind originals")
	}
	convert.EnterStage(ctx, convert.StageEncoding)
	if r.enc.gate != nil {
		select {
		case <-r.enc.gate:
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
	r.enc.mu.Lock()
	defer r.enc.mu.Unlock()
	if len(r.enc.errs) > 0 {
		err := r.enc.errs[0]
		r.enc.errs = r.enc.errs[1:]
		if err != nil {
			return err
		}
	}
	r.chunks++
	for _, c := range r.copies {
		if err := os.WriteFile(filepath.Join(r.dir, convert.CopyFileName(c)), []byte(convert.CopyFileName(c)), 0o600); err != nil {
			return err
		}
	}
	return nil
}

func (r *fakeRun) Done() bool { return r.chunks == 2 }

func (r *fakeRun) Stats() convert.CopyStats {
	return convert.CopyStats{
		Done: time.Duration(r.chunks) * 5 * time.Second, Length: 10 * time.Second, Took: time.Duration(r.chunks) * time.Second,
		Encoder: "fake", Peaks: make([]int64, len(r.copies)),
	}
}

// queueEmpty reports whether the copy queue's folder holds no title.
func (h *harness) queueEmpty() bool {
	entries, err := os.ReadDir(filepath.Join(h.dir, constants.CopyQueueDirName))
	return os.IsNotExist(err) || (err == nil && len(entries) == 0)
}

func TestANewTitleFreesItsJobSlotBeforeItsCopiesRun(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := copyAPI(task("job-1", "link"), task("job-2", "link"))
	enc := &fakeEncoder{gate: make(chan struct{})}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start})

	// No chunk gets past the gate, yet the second title gets the only slot and finishes too.
	h.waitDone(t, 2)
	api.waitQueued(t)
	if calls := api.calls(); len(calls) != 0 {
		t.Fatalf("copy calls = %q before any copy was made", calls)
	}
	api.mu.Lock()
	planned := api.finishes["job-1"].GetPlannedCopies()
	api.mu.Unlock()
	if !slices.Equal(planned, []cinemav1.CopyKind{kind720, kind480}) {
		t.Errorf("planned copies = %v, want 720p and 480p", planned)
	}

	close(enc.gate)
	add720, add480 := "add "+kind720.String(), "add "+kind480.String()
	api.waitCalls(t, add720, add480, add720, add480)
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	for i, want := range []string{"copy.1280x720.mp4", "copy.854x480.mp4"} {
		if _, stored, ok := h.gateway.Object(api.copyObjects[i]); !ok || string(stored) != want {
			t.Errorf("copy %d stored %q, want %q", i, stored, want)
		}
	}
}

var hdrRuns = []string{"copy.1280x720.mp4 copy.854x480.mp4", "copy.hevc.1920x1080.mp4 copy.hevc.1280x720.mp4 copy.hevc.3840x2160.mp4"}

func TestHDRCopiesAreMadeLastAndAddedRunByRun(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := hdrCopyAPI(task("job-1", "link"))
	enc := &fakeEncoder{gate: make(chan struct{})}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start})
	want := []string{"add " + kind720.String(), "add " + kind480.String(), "add " + hdr1080.String(), "add " + hdr720.String(), "add " + hdr4K.String()}
	for _, added := range []int{2, 5} {
		for range 2 {
			enc.gate <- struct{}{}
		}
		api.waitCalls(t, want[:added]...)
	}
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	if !slices.Equal(enc.runs, hdrRuns) {
		t.Errorf("runs = %q, want %q", enc.runs, hdrRuns)
	}
}

func TestTheStatusShowsEachEncodeOfTheCopyQueue(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := hdrCopyAPI(upgradeTask("job-1", "link"), task("job-2", "link"))
	enc := &fakeEncoder{gate: make(chan struct{})}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start})
	h.waitDone(t, 1)

	hdrWaiting := ", HEVC_1080P waiting, HEVC_720P waiting, HEVC_4K waiting"
	hdrMaking := "HEVC_1080P making 0%, HEVC_720P making 0%, HEVC_4K making 0%"
	// The upgrade's encode began first, and its next chunk waits for the new title's copies.
	api.waitCopyQueue(t, "job-2 ENCODING: 720P making 0%, 480P making 0%"+hdrWaiting, "job-1 ENCODING: 720P making 0%, 480P making 0%"+hdrWaiting)
	enc.gate <- struct{}{}
	enc.gate <- struct{}{}
	api.waitCopyQueue(t, "job-2 ENCODING: 720P making 50% 1s, 480P making 50% 1s"+hdrWaiting, "job-1 WAITING: 720P making 50%, 480P making 50%"+hdrWaiting)
	enc.gate <- struct{}{}
	// The upgrade may go on while the new title stores its first copies, so its own step can differ.
	waitFor(t, "the new title's HDR copies", func() bool {
		return strings.HasPrefix(api.copyQueue(), "job-2 ENCODING: 720P stored, 480P stored, "+hdrMaking+"\n")
	})
	// Two for the new title's HDR copies, and one for the upgrade's first run.
	for range 3 {
		enc.gate <- struct{}{}
	}
	api.waitCopyQueue(t, "job-1 ENCODING: 720P made, 480P made, "+hdrMaking)
	close(enc.gate)
	api.waitCopyQueue(t)
	h.shutdown()
}

func TestTheStatusKeepsEveryCopyListedWhileSavingAndAfterARestart(t *testing.T) {
	log := slog.New(slog.DiscardHandler)
	dir := t.TempDir()
	q := newCopyQueue(dir, log)
	made, left := queuedCopy{Kind: kind480, File: "copy.480.mp4"}, queuedCopy{Kind: hdr1080, Copy: convert.Copy{HEVC: true}}
	title := &copyEntry{JobID: "title", Stored: []storedCopy{{Kind: kind720, TookMs: 90_000}}, Copies: []queuedCopy{made, left}}
	upgrade := &copyEntry{JobID: "upgrade", QueuedAt: time.Now(), Copies: []queuedCopy{made, left}, Upgrade: &upgradeJob{}}
	q.entries = []*copyEntry{upgrade, title}
	for _, e := range q.entries {
		e.dir = filepath.Join(dir, e.JobID)
		if err := os.Mkdir(e.dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := e.save(); err != nil {
			t.Fatal(err)
		}
	}
	check := func(q *copyQueue, step cinemav1.CopyQueueStep, want ...string) {
		t.Helper()
		got := q.status()
		if len(got) != len(want) {
			t.Fatalf("status = %v, want %d titles", got, len(want))
		}
		for i, e := range got {
			if files := e.GetJobId() + ": " + describeFiles(e.GetFiles()); files != want[i] || e.GetStep() != step {
				t.Errorf("entry %d = %s %s, want %s %s", i, e.GetStep(), files, step, want[i])
			}
		}
	}

	q.startSaving(title, nil)
	q.startSaving(upgrade, []string{upgrade.videoPath()})
	saving := cinemav1.CopyQueueStep_COPY_QUEUE_STEP_SAVING
	// A new title whose job still runs is not listed.
	upgradeFiles := "480P made, HEVC_1080P waiting"
	titleFiles := "title: 720P stored, 480P made, HEVC_1080P waiting"
	check(q, saving, "upgrade: original waiting, "+upgradeFiles)
	q.start(title)
	check(q, saving, titleFiles, "upgrade: original waiting, "+upgradeFiles)

	restarted := newCopyQueue(dir, log)
	restarted.load(fakeDisk(1 << 30))
	check(restarted, cinemav1.CopyQueueStep_COPY_QUEUE_STEP_WAITING, titleFiles, "upgrade: "+upgradeFiles)
	if took := restarted.status()[0].GetFiles()[0].GetStoredInMs(); took != 90_000 {
		t.Errorf("the stored copy took %d ms after a restart, want 90000", took)
	}
}

func TestANewTitleHoldsSpaceForItsLargestRunOnly(t *testing.T) {
	queued := func(kind cinemav1.CopyKind, hevc bool, mbps int64) queuedCopy {
		return queuedCopy{Kind: kind, Copy: convert.Copy{HEVC: hevc, MaxBitrate: mbps * 1e6}}
	}
	h264 := []queuedCopy{queued(kind720, false, 5), queued(kind480, false, 2)}
	hdr := []queuedCopy{queued(hdr1080, true, 10), queued(hdr720, true, 6)}
	for _, tt := range []struct {
		name   string
		copies []queuedCopy
		want   uint64
	}{
		{"none", nil, 0},
		{"H.264 only", h264, 7e6},
		{"with HDR copies", slices.Concat(h264, hdr), 16e6},
	} {
		if got := largestRunBytes(tt.copies, 8*time.Second); got != tt.want {
			t.Errorf("%s: %d bytes, want %d", tt.name, got, tt.want)
		}
	}
}

func TestWithoutAGPUATitleFinishesWithItsOtherCopies(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := hdrCopyAPI(task("job-1", "link"), upgradeTask("job-2", "link"))
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: (&fakeEncoder{noGPU: true}).start})
	h.waitDone(t, 2)
	noSpace := " " + cinemav1.CopySkipReason_COPY_SKIP_REASON_NO_SPACE.String()
	skipped := []string{hdr1080.String() + noSpace, hdr720.String() + noSpace, hdr4K.String() + noSpace}
	api.waitCalls(t, "add "+kind720.String(), "add "+kind480.String(), "skip "+skipped[0], "skip "+skipped[1], "skip "+skipped[2])
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	upgrade := api.finish("job-2")
	if got := copyKinds(upgrade); !slices.Equal(got, []cinemav1.CopyKind{kind720, kind480}) {
		t.Errorf("the upgrade finished with copies %v, want 720p and 480p", got)
	}
	if got := skips(upgrade); !slices.Equal(got, skipped) {
		t.Errorf("the upgrade skipped %q, want %q", got, skipped)
	}
}

func TestAFailedRunCostsOnlyItsOwnCopies(t *testing.T) {
	broken := errors.New("ffmpeg failed")
	upgrade := upgradeTask("job-1", "link")
	path, _ := localFile(t, 1000)
	api := hdrCopyAPI(upgrade)
	// The first run uses its three tries up, and the second needs two more.
	enc := &fakeEncoder{errs: []error{broken, broken, broken, broken, broken}}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start})
	h.waitDone(t, 1)
	h.shutdown()
	finish := api.finish("job-1")
	if got := copyKinds(finish); !slices.Equal(got, []cinemav1.CopyKind{hdr1080, hdr720, hdr4K}) {
		t.Errorf("finished with copies %v, want the HDR ones", got)
	}
	failed := " " + cinemav1.CopySkipReason_COPY_SKIP_REASON_FAILED.String()
	if got := skips(finish); !slices.Equal(got, []string{kind720.String() + failed, kind480.String() + failed}) {
		t.Errorf("skipped %q, want the H.264 copies as failed", got)
	}
}

func TestACopyOverItsCapCostsOnlyItself(t *testing.T) {
	over := &convert.OverCapError{Copy: convert.Copy{Width: 1280, Height: 720, HEVC: true, AverageBitrate: 800_000, MaxBitrate: 1_600_000}}
	for name, job := range map[string]*cinemav1.DownloadTask{"new title": task("job-1", "link"), "upgrade": upgradeTask("job-1", "link")} {
		t.Run(name, func(t *testing.T) {
			path, _ := localFile(t, 1000)
			api := hdrCopyAPI(job)
			// The H.264 run takes two chunks, then the HDR run uses its three tries up.
			enc := &fakeEncoder{errs: []error{nil, nil, over, over, over}}
			h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start})
			h.waitDone(t, 1)
			waitFor(t, "the queue to empty", h.queueEmpty)
			h.shutdown()
			failed := hdr720.String() + " " + cinemav1.CopySkipReason_COPY_SKIP_REASON_FAILED.String()
			if name == "upgrade" {
				finish := api.finish("job-1")
				if got := copyKinds(finish); !slices.Equal(got, []cinemav1.CopyKind{kind720, kind480, hdr1080, hdr4K}) {
					t.Errorf("finished with copies %v, want all but the 720p HDR one", got)
				}
				if got := skips(finish); !slices.Equal(got, []string{failed}) {
					t.Errorf("skipped %q, want %q", got, failed)
				}
				return
			}
			api.waitCalls(t, "add "+kind720.String(), "add "+kind480.String(), "skip "+failed, "add "+hdr1080.String(), "add "+hdr4K.String())
		})
	}
}

func TestAFailedRunLeavesNoFiles(t *testing.T) {
	w := &Worker{log: slog.New(slog.DiscardHandler), copies: newCopyQueue(t.TempDir(), slog.New(slog.DiscardHandler))}
	w.startCopies = (&fakeEncoder{errs: []error{nil, errors.New("one"), errors.New("two"), errors.New("three")}}).start
	e := &copyEntry{dir: t.TempDir(), Copies: []queuedCopy{{Kind: hdr720, Copy: convert.Copy{Width: 1280, Height: 720, HEVC: true}}}}
	if err := os.WriteFile(e.videoPath(), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	failed, err := w.encodeRun(context.Background(), e, e.nextRun(), w.log)
	if failed == nil || err != nil {
		t.Fatalf("encodeRun() = %v, %v, want a failed run", failed, err)
	}
	if left, _ := filepath.Glob(e.path("copy.*")); len(left) > 0 {
		t.Errorf("files left behind: %q", left)
	}
	if got := describeFiles(e.status()); got != "HEVC_720P waiting" {
		t.Errorf("status after the failed run = %q, want no progress", got)
	}
}

func TestEachRunsCopiesAreNamedOnTheJob(t *testing.T) {
	l := &lease{}
	var named []cinemav1.CopyKind
	for _, run := range [][]cinemav1.CopyKind{{kind720, kind480}, {hdr1080, hdr720, hdr4K}} {
		for range 3 {
			l.copied(run, convert.CopyStats{})
			sent := copyProgress(l.copying.kinds[0], l.copying.stats)
			named = append(named, sent.GetKind())
			l.copySent(sent)
		}
	}
	if want := []cinemav1.CopyKind{kind720, kind480, kind480, hdr1080, hdr720, hdr4K}; !slices.Equal(named, want) {
		t.Errorf("reports named %v, want %v", named, want)
	}
}

func TestARestartResumesTheCopyQueue(t *testing.T) {
	path, _ := localFile(t, 1000)
	dir := t.TempDir()
	api := copyAPI(task("job-1", "link"))
	enc := &fakeEncoder{gate: make(chan struct{})}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start, dir: dir})
	h.waitDone(t, 1)
	enc.gate <- struct{}{}
	saved := func() []*copyEntry {
		q := newCopyQueue(filepath.Join(dir, constants.CopyQueueDirName), slog.New(slog.DiscardHandler))
		q.load(fakeDisk(1 << 30))
		return q.entries
	}
	// The encode under way is already counted, so a kill now would leave it as a lost run.
	if q := saved(); len(q) != 1 || q[0].Runs != 1 {
		t.Fatalf("queue during the encode = %+v, want one title with one run", q)
	}
	h.shutdown()

	// The next run makes the copies from the start again, and a clean stop is not a lost run.
	if q := saved(); len(q) != 1 || q[0].Runs != 0 || q[0].encoded() {
		t.Fatalf("queue after the stop = %+v, want one title with no lost runs", q)
	}
	enc = &fakeEncoder{}
	h = start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start, dir: dir})
	api.waitCalls(t, "add "+kind720.String(), "add "+kind480.String())
	waitFor(t, "the queue to empty", h.queueEmpty)
}

func TestLoadDropsTitlesWhoseRunsKeepGettingLost(t *testing.T) {
	dir := t.TempDir()
	log := slog.New(slog.DiscardHandler)
	disk := fakeDisk(1 << 30)
	now := time.Now()
	for name, e := range map[string]copyEntry{
		"newer":     {Runs: constants.CopyMaxLostRuns - 1, QueuedAt: now, Copies: []queuedCopy{{Kind: kind720}}},
		"older":     {QueuedAt: now.Add(-time.Hour), Copies: []queuedCopy{{Kind: kind720}}},
		"lost":      {Runs: constants.CopyMaxLostRuns, QueuedAt: now, Copies: []queuedCopy{{Kind: kind720}}},
		"no-entry":  {},
		"cut-short": {},
	} {
		e.JobID, e.dir = name, filepath.Join(dir, name)
		if err := os.Mkdir(e.dir, 0o700); err != nil {
			t.Fatal(err)
		}
		switch name {
		case "no-entry":
		case "cut-short":
			if err := os.WriteFile(filepath.Join(e.dir, constants.CopyEntryName), []byte(`{"JobID":`), 0o600); err != nil {
				t.Fatal(err)
			}
		default:
			if err := e.save(); err != nil {
				t.Fatal(err)
			}
		}
	}
	q := newCopyQueue(dir, log)
	q.load(disk)
	var kept []string
	for _, e := range q.entries {
		kept = append(kept, e.JobID)
	}
	if want := []string{"older", "newer"}; !slices.Equal(kept, want) {
		t.Errorf("kept %q, want %q", kept, want)
	}
	left, err := os.ReadDir(dir)
	if err != nil || len(left) != 2 {
		t.Errorf("folders left = %v (%v), want only the kept titles'", left, err)
	}
}

func TestAJobRunAgainGetsItsOwnQueueFolder(t *testing.T) {
	q := newCopyQueue(filepath.Join(t.TempDir(), "copies"), slog.New(slog.DiscardHandler))
	disk := fakeDisk(1 << 30)
	entries := make([]*copyEntry, 2)
	for i := range entries {
		video, _ := localFile(t, 100)
		entries[i] = &copyEntry{JobID: "job-1", Copies: []queuedCopy{{Kind: kind720}}}
		if ok, err := q.take(entries[i], video, nil, disk); !ok || err != nil {
			t.Fatalf("take = %v, %v", ok, err)
		}
	}
	q.remove(entries[0])
	if _, err := os.Stat(entries[1].videoPath()); err != nil {
		t.Errorf("dropping the first entry took the second one's video: %v", err)
	}
}

func TestCopiesFailAfterThreeEncodeErrors(t *testing.T) {
	path, _ := localFile(t, 1000)
	broken := errors.New("ffmpeg failed")
	api := copyAPI(task("job-1", "link"))
	enc := &fakeEncoder{errs: []error{broken, nil, broken, broken}}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start})
	api.waitCalls(t, "skip "+kind720.String()+" COPY_SKIP_REASON_FAILED", "skip "+kind480.String()+" COPY_SKIP_REASON_FAILED")
	waitFor(t, "the queue to empty", h.queueEmpty)
	if n := enc.started(); n != 1 {
		t.Errorf("the film started %d times, want the same chunk tried again", n)
	}
}

func TestAFullDiskLetsTheOtherTitlesGoOn(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := copyAPI(task("job-1", "link"), task("job-2", "link"))
	// The first title fills the disk three times, which must not use its three tries up.
	enc := &fakeEncoder{gate: make(chan struct{}), errs: []error{syscall.ENOSPC, nil, nil, syscall.ENOSPC, syscall.ENOSPC}}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start, retryBackoff: time.Millisecond})
	h.waitDone(t, 2)
	api.waitQueued(t)
	close(enc.gate)
	add720, add480 := "add "+kind720.String(), "add "+kind480.String()
	api.waitCalls(t, add720, add480, add720, add480)
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	if want := []string{"job-2", "job-2", "job-1", "job-1"}; !slices.Equal(api.copyJobs, want) {
		t.Errorf("copies added for %q, want %q", api.copyJobs, want)
	}
}

// refusingUploader fails the first upload of a quality copy with err.
type refusingUploader struct {
	Uploader
	err     error
	refused atomic.Bool
}

func (u *refusingUploader) Upload(ctx context.Context, path string, plan upload.Plan, ticket string) (string, error) {
	if strings.HasPrefix(filepath.Base(path), "copy.") && !u.refused.Swap(true) {
		return "", fmt.Errorf("commit object: %w", u.err)
	}
	return u.Uploader.Upload(ctx, path, plan, ticket)
}

func TestAGatewayErrorOnlySkipsACopyThatHasNoRoom(t *testing.T) {
	add720, add480 := "add "+kind720.String(), "add "+kind480.String()
	for name, tt := range map[string]struct {
		err  error
		want []string
	}{
		"missing chunk": {connect.NewError(connect.CodeFailedPrecondition, "chunk not found"), []string{add720, add480}},
		"full":          {upload.ErrNoSpace, []string{"skip " + kind720.String() + " COPY_SKIP_REASON_NO_SPACE", add480}},
	} {
		t.Run(name, func(t *testing.T) {
			path, _ := localFile(t, 1000)
			api := copyAPI(task("job-1", "link"))
			enc := &fakeEncoder{}
			h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start, retryBackoff: time.Millisecond,
				uploader: func(u Uploader) Uploader { return &refusingUploader{Uploader: u, err: tt.err} }})
			api.waitCalls(t, tt.want...)
			waitFor(t, "the queue to empty", h.queueEmpty)
			if n := enc.started(); n != 1 {
				t.Errorf("encoded %d times, want once", n)
			}
		})
	}
}

func TestACopyTheTitleNoLongerWantsIsDroppedAlone(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := copyAPI(task("job-1", "link"))
	api.addErrs = []error{connect.NewError(connect.CodeFailedPrecondition, "the file does not wait for this copy")}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: (&fakeEncoder{}).start})
	api.waitCalls(t, "add "+kind480.String())
	waitFor(t, "the queue to empty", h.queueEmpty)
}

func TestACopyRefusedForSpaceIsSkippedAlone(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := copyAPI(task("job-1", "link"))
	api.refuseCopies = []cinemav1.CopyKind{kind720}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: (&fakeEncoder{}).start})
	api.waitCalls(t, "skip "+kind720.String()+" COPY_SKIP_REASON_NO_SPACE", "add "+kind480.String())
	waitFor(t, "the queue to empty", h.queueEmpty)
}

func TestAnOutageKeepsTheEncodedCopies(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := copyAPI(task("job-1", "link"))
	api.addErrs = []error{connect.NewError(connect.CodeUnavailable, "restarting"), connect.NewError(connect.CodeUnavailable, "restarting")}
	enc := &fakeEncoder{}
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start, retryBackoff: time.Millisecond})
	api.waitCalls(t, "add "+kind720.String(), "add "+kind480.String())
	waitFor(t, "the queue to empty", h.queueEmpty)
	if n := enc.started(); n != 1 {
		t.Errorf("encoded %d times, want once", n)
	}
}

func TestATitleTheAPINoLongerWaitsForIsDropped(t *testing.T) {
	dir := t.TempDir()
	e := &copyEntry{
		JobID: "job-1", LeaseToken: "lease-job-1", QueuedAt: time.Now().Add(-constants.CopyMaxAge - time.Hour),
		Copies: []queuedCopy{{Kind: kind720, File: "copy.1280x720.mp4"}},
		dir:    filepath.Join(dir, constants.CopyQueueDirName, "job-1"),
	}
	if err := os.MkdirAll(e.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(e.dir, e.Copies[0].File), []byte("copy"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := e.save(); err != nil {
		t.Fatal(err)
	}
	api := copyAPI()
	api.finished["job-1"] = "video"
	api.addErrs = []error{connect.NewError(connect.CodeUnavailable, "restarting")}
	h := start(t, api, localFetcher{}, 1, options{dir: dir, retryBackoff: time.Millisecond})
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	if calls := api.calls(); len(calls) != 0 {
		t.Errorf("copy calls = %q, want no second try", calls)
	}
}

func TestATitleOverTheBudgetFinishesWithoutCopies(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := copyAPI(task("job-1", "link"), task("job-2", "link"))
	enc := &fakeEncoder{gate: make(chan struct{})}
	// One title is over the budget by itself, which an empty queue takes all the same.
	h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start, copyBudget: 1000})
	h.waitDone(t, 2)
	h.shutdown()
	if n := len(api.finishes["job-1"].GetPlannedCopies()); n != 2 {
		t.Errorf("the first title planned %d copies, want 2", n)
	}
	if n := len(api.finishes["job-2"].GetPlannedCopies()); n != 0 {
		t.Errorf("the second title planned %d copies, want none", n)
	}
}

func TestTitlesThatGetNoCopiesHere(t *testing.T) {
	for name, tt := range map[string]struct {
		task         *cinemav1.DownloadTask
		duplicate    bool
		refuseFinish int
	}{
		"duplicate": {task: task("job-1", "link"), duplicate: true},
		// The API runs the job again, which then queues its own video.
		"failed finish": {task: task("job-1", "link"), refuseFinish: 1},
	} {
		t.Run(name, func(t *testing.T) {
			path, _ := localFile(t, 1000)
			api := copyAPI(tt.task)
			api.duplicate, api.refuseFinish = tt.duplicate, tt.refuseFinish
			enc := &fakeEncoder{}
			h := start(t, api, localFetcher{path}, 1, options{converter: shortConverter{}, startCopies: enc.start})
			h.waitDone(t, 1)
			h.shutdown()
			if !h.queueEmpty() || enc.started() != 0 {
				t.Error("the title was queued for copies")
			}
			if planned := api.finishes["job-1"].GetPlannedCopies(); !tt.duplicate && len(planned) != 0 {
				t.Errorf("planned %v, want none", planned)
			}
		})
	}
}

// hdrConverter reports an anamorphic Dolby Vision file with an HDR10 base.
type hdrConverter struct{ copyConverter }

func (c hdrConverter) Convert(ctx context.Context, src, dir, language string) (convert.HLS, error) {
	hls, err := c.copyConverter.Convert(ctx, src, dir, language)
	hls.DolbyVisionProfile = 8
	return hls, err
}

func (hdrConverter) Quality(context.Context, convert.HLS) (convert.Quality, error) {
	return convert.Quality{Width: 1440, DisplayWidth: 1920, Height: 1080, Codec: "hevc", Duration: 10 * time.Second, SizeBytes: 9_000_000, VideoBytes: 5_000_000, Transfer: "smpte2084"}, nil
}

func TestThePlanCarriesWhatWasProbed(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "link"))
	h := start(t, api, localFetcher{path}, 1, options{converter: hdrConverter{}})
	h.waitDone(t, 1)
	h.shutdown()
	got := api.probed["job-1"]
	if got.GetWidth() != 1920 || got.GetHeight() != 1080 || got.GetCodec() != cinemav1.VideoCodec_VIDEO_CODEC_HEVC ||
		got.GetRange() != cinemav1.VideoRange_VIDEO_RANGE_PQ || got.GetDolbyVisionProfile() != 8 || got.GetBitrate() != 4_000_000 {
		t.Errorf("probed = %v, want 1920x1080 HEVC in PQ with Dolby Vision 8 at 4 Mbps", got)
	}
	if !h.queueEmpty() {
		t.Error("a title with an empty plan was queued")
	}
}

func TestANewTitleGainsPlayableCopies(t *testing.T) {
	if err := convert.CheckTools(); err != nil {
		t.Skip(err)
	}
	path := filepath.Join(t.TempDir(), "movie.mkv")
	if err := os.WriteFile(path, makeMedia(t, "movie.mkv", 4, "libx264", "aac"), 0o600); err != nil {
		t.Fatal(err)
	}
	api := newFakeAPI(task("job-1", "link"))
	api.plan = []*cinemav1.PlannedCopy{plannedCopy(kind480, 160, 90)}
	h := start(t, api, localFetcher{path}, 1, options{converter: convert.New(1)})
	h.waitDone(t, 1)
	api.waitCalls(t, "add "+kind480.String())
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	_, stored, ok := h.gateway.Object(api.copyObjects[0])
	if !ok {
		t.Fatal("the copy was not stored")
	}
	out := filepath.Join(t.TempDir(), "copy.mp4")
	if err := os.WriteFile(out, stored, 0o600); err != nil {
		t.Fatal(err)
	}
	streams, err := convert.Probe(context.Background(), out)
	if err != nil || len(streams) != 1 || streams[0].Codec != "h264" {
		t.Errorf("stored copy = %+v (%v), want one H.264 stream", streams, err)
	}
}
