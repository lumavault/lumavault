package worker

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"google.golang.org/protobuf/types/known/timestamppb"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
)

func upgradeTask(jobID, url string) *cinemav1.DownloadTask {
	t := task(jobID, url)
	t.Kind = cinemav1.DownloadJobKind_DOWNLOAD_JOB_KIND_UPGRADE
	return t
}

// fetchCounter counts the downloads of a localFetcher.
type fetchCounter struct {
	localFetcher
	n *atomic.Int32
}

func (f fetchCounter) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	f.n.Add(1)
	return f.localFetcher.Fetch(ctx, task, dir, space, report)
}

func countFetches(t *testing.T) fetchCounter {
	path, _ := localFile(t, 1000)
	return fetchCounter{localFetcher{path}, &atomic.Int32{}}
}

// shortSubtitles is a shortConverter that also writes one subtitle and one surround track.
type shortSubtitles struct{ shortConverter }

func (shortSubtitles) Convert(_ context.Context, src, dir, _ string) (convert.HLS, error) {
	return writeHLS(src, dir, []convert.AudioTrack{copyAudio, {StreamIndex: 2, Language: "fr", Codec: "eac3", Channels: 6}})
}

func (shortSubtitles) Subtitles(ctx context.Context, src, dir string) ([]convert.Subtitle, error) {
	return subtitleConverter{tracks: []convert.Subtitle{{Language: "en"}}}.Subtitles(ctx, src, dir)
}

func (a *fakeAPI) finish(jobID string) *cinemav1.FinishDownloadJobRequest {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.finishes[jobID]
}

func (a *fakeAPI) enqueue(task *cinemav1.DownloadTask) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.queue = append(a.queue, task)
}

func (a *fakeAPI) reportCount() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.reports
}

func (a *fakeAPI) releasedJobs() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.released)
}

func copyKinds(finish *cinemav1.FinishDownloadJobRequest) []cinemav1.CopyKind {
	var kinds []cinemav1.CopyKind
	for _, c := range finish.GetCopies() {
		kinds = append(kinds, c.GetKind())
	}
	return kinds
}

// skips lists the copies a finish skipped as "KIND REASON".
func skips(finish *cinemav1.FinishDownloadJobRequest) []string {
	var out []string
	for _, c := range finish.GetSkippedCopies() {
		out = append(out, c.GetKind().String()+" "+c.GetReason().String())
	}
	return out
}

func TestAnUpgradeFreesItsSlotAndFinishesOnceWithItsCopies(t *testing.T) {
	copying := cinemav1.DownloadStep_DOWNLOAD_STEP_COPYING
	for _, kind := range []cinemav1.DownloadJobKind{cinemav1.DownloadJobKind_DOWNLOAD_JOB_KIND_UPGRADE, cinemav1.DownloadJobKind_DOWNLOAD_JOB_KIND_REDOWNLOAD} {
		t.Run(kind.String(), func(t *testing.T) {
			upgrade := task("job-1", "link")
			upgrade.Kind = kind
			api := copyAPI(upgrade)
			subs := newFakeAttacher(nil)
			enc := &fakeEncoder{gate: make(chan struct{})}
			fetcher := countFetches(t)
			h := start(t, api, fetcher, 1, options{converter: shortSubtitles{}, startCopies: enc.start, subtitles: subs})
			waitFor(t, "the Copying step", func() bool { return api.sawStep("job-1", copying) })

			// The only slot is free for another title while no chunk gets past the gate.
			next := task("job-2", "link")
			api.mu.Lock()
			api.plan = nil
			api.mu.Unlock()
			api.enqueue(next)
			h.waitDone(t, 1)
			before := api.reportCount()
			waitFor(t, "the lease to be renewed", func() bool { return api.reportCount() > before+3 })
			api.mu.Lock()
			if api.finishes["job-1"] != nil || len(api.manifests["job-1"]) != 0 {
				t.Error("the upgrade stored or finished something before its copies were made")
			}
			api.mu.Unlock()

			reported := func(line string) func() bool {
				return func() bool {
					api.mu.Lock()
					defer api.mu.Unlock()
					return slices.Contains(api.copyReports["job-1"], kind480.String()+line)
				}
			}
			waitFor(t, "both copies to be named", reported(" 0%"))
			enc.gate <- struct{}{}
			waitFor(t, "progress halfway", reported(" 50%"))
			close(enc.gate)
			h.waitDone(t, 1)
			subs.waitCalls(t, 1)
			waitFor(t, "the queue to empty", h.queueEmpty)
			h.shutdown()

			finish := api.finish("job-1")
			if got := copyKinds(finish); !slices.Equal(got, []cinemav1.CopyKind{kind720, kind480}) {
				t.Errorf("finished with copies %v, want 720p and 480p", got)
			}
			if len(finish.GetPlannedCopies()) != 0 || len(finish.GetSkippedCopies()) != 0 || len(api.calls()) != 0 {
				t.Error("an upgrade's copies must only come with its finish")
			}
			for id, want := range map[string]string{
				finish.GetCopies()[0].GetObjectId():                 "copy.1280x720.mp4",
				finish.GetCopies()[1].GetObjectId():                 "copy.854x480.mp4",
				finish.GetAudioTracks()[0].GetObjectId():            "audio en",
				finish.GetAudioTracks()[1].GetObjectId():            "audio fr",
				finish.GetAudioTracks()[1].GetAacFallbackObjectId(): "fallback fr",
			} {
				if _, stored, ok := h.gateway.Object(id); !ok || string(stored) != want {
					t.Errorf("object %q holds %q, want %q", id, stored, want)
				}
			}
			if _, stored, _ := h.gateway.Object(finish.GetHlsVideoObjectId()); len(stored) != 1000 {
				t.Errorf("the stored video has %d bytes, want 1000", len(stored))
			}
			if len(subs.attached["file-job-1"]) != 1 {
				t.Error("the subtitle was not attached to the new file")
			}
			// Each kind is named once, then the percent goes on under the last.
			if got := api.copyReports["job-1"][:3]; !slices.Equal(got, []string{kind720.String() + " 0%", kind480.String() + " 0%", kind480.String() + " 50%"}) {
				t.Errorf("copy progress = %q", got)
			}
			select {
			case id := <-api.done:
				t.Errorf("%s ended a second time", id)
			default:
			}
			if len(api.released) != 0 || len(api.failures) != 0 {
				t.Errorf("released %q and failed %v, want neither", api.released, api.failures)
			}
		})
	}
}

// stopWithQueuedUpgrade runs job-1, an upgrade, until its copies are being made, then stops the
// worker and returns its folder.
func stopWithQueuedUpgrade(t *testing.T, fetcher fetch.Fetcher) string {
	t.Helper()
	dir := t.TempDir()
	api := copyAPI(upgradeTask("job-1", "link"))
	enc := &fakeEncoder{gate: make(chan struct{})}
	h := start(t, api, fetcher, 1, options{converter: shortSubtitles{}, startCopies: enc.start, dir: dir})
	waitFor(t, "the encode", func() bool { return enc.started() == 1 })
	h.shutdown()
	if got := api.releasedJobs(); !slices.Equal(got, []string{"job-1"}) {
		t.Fatalf("released %q at the stop, want the upgrade", got)
	}
	return dir
}

// editEntry changes the one entry saved under dir's copy queue.
func editEntry(t *testing.T, dir string, edit func(e *copyEntry)) {
	t.Helper()
	q := newCopyQueue(filepath.Join(dir, constants.CopyQueueDirName), slog.New(slog.DiscardHandler))
	q.load(fakeDisk(1 << 30))
	if len(q.entries) != 1 {
		t.Fatalf("%d titles are queued, want 1", len(q.entries))
	}
	edit(q.entries[0])
	if err := q.entries[0].save(); err != nil {
		t.Fatal(err)
	}
}

func TestARestartedUpgradeCarriesOnWithItsFiles(t *testing.T) {
	fetcher := countFetches(t)
	dir := stopWithQueuedUpgrade(t, fetcher)

	// The copies go on being made before the API hands the job out again, under a new lease.
	api := copyAPI()
	enc := &fakeEncoder{}
	h := start(t, api, fetcher, 1, options{converter: shortSubtitles{}, startCopies: enc.start, dir: dir})
	var e *copyEntry
	waitFor(t, "the queue to load", func() bool { e = h.worker.copies.upgrade("job-1"); return e != nil })
	<-e.made
	again := upgradeTask("job-1", "link")
	again.LeaseToken = "second-lease"
	api.enqueue(again)
	h.waitDone(t, 1)
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	finish := api.finish("job-1")
	if len(finish.GetCopies()) != 2 || finish.GetLeaseToken() != "second-lease" {
		t.Errorf("finished with %d copies under %q, want 2 under the new lease", len(finish.GetCopies()), finish.GetLeaseToken())
	}
	if n := fetcher.n.Load(); n != 1 {
		t.Errorf("downloaded %d times, want once", n)
	}
}

func TestAJobWithAnotherReleaseDropsTheQueuedFiles(t *testing.T) {
	fetcher := countFetches(t)
	dir := stopWithQueuedUpgrade(t, fetcher)
	api := copyAPI(upgradeTask("job-1", "another-link"))
	h := start(t, api, fetcher, 1, options{converter: shortSubtitles{}, startCopies: (&fakeEncoder{}).start, dir: dir})
	h.waitDone(t, 1)
	waitFor(t, "the queue to empty", h.queueEmpty)
	if n := fetcher.n.Load(); n != 2 {
		t.Errorf("downloaded %d times, want each release once", n)
	}
}

func TestAnUpgradeThatLosesItsLeaseKeepsItsFiles(t *testing.T) {
	fetcher := countFetches(t)
	first := upgradeTask("job-1", "link")
	api := copyAPI(first)
	enc := &fakeEncoder{gate: make(chan struct{})}
	h := start(t, api, fetcher, 1, options{converter: shortSubtitles{}, startCopies: enc.start})
	waitFor(t, "the encode", func() bool { return enc.started() == 1 })
	e := h.worker.copies.upgrade("job-1")
	lease := func() *lease {
		h.worker.copies.mu.Lock()
		defer h.worker.copies.mu.Unlock()
		return e.lease
	}
	waitFor(t, "the open job", func() bool { return lease() != nil })

	api.mu.Lock()
	api.dropReports = true
	api.mu.Unlock()
	// A report already on its way may still renew the lease once.
	waitFor(t, "the lease to be lost", func() bool {
		if l := lease(); l != nil {
			l.renewed(time.Now().Add(-time.Second))
			return false
		}
		return true
	})
	api.mu.Lock()
	api.dropReports = false
	api.mu.Unlock()
	api.enqueue(upgradeTask("job-1", "link"))
	close(enc.gate)
	h.waitDone(t, 1)
	waitFor(t, "the queue to empty", h.queueEmpty)
	if n, runs := fetcher.n.Load(), enc.started(); n != 1 || runs != 1 {
		t.Errorf("downloaded %d times and encoded %d times, want once each", n, runs)
	}
}

func TestACancelledUpgradeStopsItsEncode(t *testing.T) {
	api := copyAPI(upgradeTask("job-1", "link"))
	enc := &fakeEncoder{gate: make(chan struct{})}
	h := start(t, api, countFetches(t), 1, options{converter: shortSubtitles{}, startCopies: enc.start})
	waitFor(t, "the encode", func() bool { return enc.started() == 1 })
	api.mu.Lock()
	api.cancelled["job-1"] = true
	api.mu.Unlock()
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	if api.finish("job-1") != nil || len(api.released) != 0 || len(api.failures) != 0 {
		t.Error("a cancelled upgrade must end without another call")
	}
}

func TestCopiesThatCannotBeMadeNeverHoldUpAnUpgrade(t *testing.T) {
	failed720, failed480 := kind720.String()+" COPY_SKIP_REASON_FAILED", kind480.String()+" COPY_SKIP_REASON_FAILED"
	noSpace720, noSpace480 := kind720.String()+" COPY_SKIP_REASON_NO_SPACE", kind480.String()+" COPY_SKIP_REASON_NO_SPACE"
	broken := errors.New("ffmpeg failed")

	t.Run("ffmpeg errors", func(t *testing.T) {
		api := copyAPI(upgradeTask("job-1", "link"))
		enc := &fakeEncoder{errs: []error{broken, broken, broken}}
		h := start(t, api, countFetches(t), 1, options{converter: shortSubtitles{}, startCopies: enc.start})
		h.waitDone(t, 1)
		if got := skips(api.finish("job-1")); !slices.Equal(got, []string{failed720, failed480}) {
			t.Errorf("skipped %q", got)
		}
	})
	t.Run("full library", func(t *testing.T) {
		api := copyAPI(upgradeTask("job-1", "link"))
		api.refuseCopies = []cinemav1.CopyKind{kind720}
		api.giveUpAfter = 2
		h := start(t, api, countFetches(t), 1, options{converter: shortSubtitles{}, startCopies: (&fakeEncoder{}).start})
		// The wait that gives up counts as an end too.
		h.waitDone(t, 2)
		finish := api.finish("job-1")
		if got := skips(finish); !slices.Equal(got, []string{noSpace720}) || !slices.Equal(copyKinds(finish), []cinemav1.CopyKind{kind480}) {
			t.Errorf("skipped %q and finished with %v, want only 720p skipped", got, copyKinds(finish))
		}
	})
	for name, edit := range map[string]func(e *copyEntry){
		"waited too long": func(e *copyEntry) { e.QueuedAt = time.Now().Add(-constants.CopyMaxAge) },
		"kept crashing":   func(e *copyEntry) { e.Runs = constants.CopyMaxLostRuns },
	} {
		t.Run(name, func(t *testing.T) {
			fetcher := countFetches(t)
			dir := stopWithQueuedUpgrade(t, fetcher)
			editEntry(t, dir, edit)
			api := copyAPI(upgradeTask("job-1", "link"))
			enc := &fakeEncoder{gate: make(chan struct{})}
			h := start(t, api, fetcher, 1, options{converter: shortSubtitles{}, startCopies: enc.start, dir: dir})
			h.waitDone(t, 1)
			waitFor(t, "the queue to empty", h.queueEmpty)
			finish := api.finish("job-1")
			if got := skips(finish); !slices.Equal(got, []string{noSpace720, noSpace480}) || len(finish.GetCopies()) != 0 {
				t.Errorf("skipped %q, want both copies left for later", got)
			}
			if n := fetcher.n.Load(); n != 1 {
				t.Errorf("downloaded %d times, want once", n)
			}
		})
	}
}

func TestAnOutageWhileSavingIsTriedAgain(t *testing.T) {
	api := copyAPI(upgradeTask("job-1", "link"))
	api.refuseFinish = 2
	h := start(t, api, countFetches(t), 1, options{converter: shortSubtitles{}, startCopies: (&fakeEncoder{}).start, retryBackoff: time.Millisecond,
		uploader: func(u Uploader) Uploader {
			return &refusingUploader{Uploader: u, err: connect.NewError(connect.CodeUnavailable, "restarting")}
		}})
	h.waitDone(t, 1)
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	// The video, two tracks with one fallback, and two copies. The copy whose first upload failed
	// asks for no second ticket, since the API would hold room for both.
	if n := len(api.manifests["job-1"]); n != 6 {
		t.Errorf("asked for %d upload tickets, want 6", n)
	}
	if len(api.failures["job-1"]) != 0 {
		t.Errorf("failures = %q, want none", api.failures["job-1"])
	}
}

func TestARefusedUpgradeLeavesItsNextCandidateToTheQueue(t *testing.T) {
	api := copyAPI(upgradeTask("job-1", "link"))
	api.finishErrs = []error{connect.NewError(connect.CodeInvalidArgument, "re-download runs 90 min, the stored file 120 min")}
	api.nextTasks["job-1"] = []*cinemav1.DownloadTask{upgradeTask("job-1", "next-link")}
	h := start(t, api, countFetches(t), 1, options{converter: shortSubtitles{}, startCopies: (&fakeEncoder{}).start})
	waitFor(t, "the job to go back", func() bool { return len(api.releasedJobs()) == 1 })
	waitFor(t, "the queue to empty", h.queueEmpty)
	h.shutdown()
	if got := api.failKinds["job-1"]; !slices.Equal(got, []cinemav1.DownloadFailureKind{cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RELEASE}) {
		t.Errorf("failure kinds = %v, want one that blames the release", got)
	}
}

func TestAnUpgradeStoresOldUploadsAgain(t *testing.T) {
	dir := stopWithQueuedUpgrade(t, countFetches(t))
	api := copyAPI()
	h := start(t, api, countFetches(t), 1, options{startCopies: (&fakeEncoder{}).start, dir: dir})
	waitFor(t, "the queue to load", func() bool { return h.worker.copies.upgrade("job-1") != nil })
	e := h.worker.copies.upgrade("job-1")
	<-e.made
	l := newLease(upgradeTask("job-1", "link"))
	s, err := h.worker.newUpgradeSave(e, l)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range s.files {
		// As old as after a copy's 24 hour wait for room.
		f.objectID, f.storedAt = "stored-before", time.Now().Add(-25*time.Hour)
		if f.path == e.videoPath() {
			f.storedAt = time.Now().Add(-constants.UpgradeUploadMaxAge - time.Minute)
		}
	}
	if _, err := h.worker.saveUpgrade(t.Context(), s, l, slog.New(slog.DiscardHandler)); err != nil {
		t.Fatal(err)
	}
	finish := api.finish("job-1")
	if finish.GetHlsVideoObjectId() == "stored-before" || finish.GetCopies()[0].GetObjectId() != "stored-before" {
		t.Error("want only the file stored too long ago stored again")
	}
}

func TestAnUpgradesChunksWaitForNewTitles(t *testing.T) {
	q := newCopyQueue(filepath.Join(t.TempDir(), "copies"), slog.New(slog.DiscardHandler))
	upgrade := &copyEntry{Upgrade: &upgradeJob{}, ready: true}
	title := &copyEntry{ready: true, release: func() {}, dir: filepath.Join(q.dir, "title")}
	q.entries = []*copyEntry{upgrade, title}
	waits := func() bool {
		ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
		defer cancel()
		return q.waitTurn(ctx, upgrade) != nil
	}
	if !waits() {
		t.Error("the upgrade went before a new title's copies")
	}
	q.rest(true)
	if waits() {
		t.Error("the upgrade waited for a runner that rests")
	}
	q.rest(false)
	q.setState(title, copySaving)
	if waits() {
		t.Error("the upgrade waited for copies that are encoded")
	}
	q.setState(title, copyWaiting)
	woken := make(chan error, 1)
	go func() { woken <- q.waitTurn(t.Context(), upgrade) }()
	q.remove(title)
	select {
	case err := <-woken:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(waitTimeout):
		t.Error("the upgrade still waits after the last new title left")
	}
}

func TestAnUpgradeBehindANewTitleReportsThatItWaits(t *testing.T) {
	copying, waiting := cinemav1.DownloadStep_DOWNLOAD_STEP_COPYING, cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_COPIES
	upgrade := task("job-1", "link")
	upgrade.Kind = cinemav1.DownloadJobKind_DOWNLOAD_JOB_KIND_REDOWNLOAD
	api := copyAPI(upgrade)
	enc := &fakeEncoder{gate: make(chan struct{})}
	h := start(t, api, countFetches(t), 1, options{converter: shortSubtitles{}, startCopies: enc.start})
	stepIs := func(want cinemav1.DownloadStep) func() bool {
		return func() bool {
			api.mu.Lock()
			defer api.mu.Unlock()
			return api.lastStep["job-1"] == want
		}
	}
	waitFor(t, "the first chunk", stepIs(copying))

	api.enqueue(task("job-2", "link"))
	h.waitDone(t, 1)
	waitFor(t, "the new title's encode", func() bool { return enc.started() == 2 })
	// The upgrade waited at the gate first, so this ends its chunk.
	enc.gate <- struct{}{}
	waitFor(t, "the upgrade to wait", stepIs(waiting))
	waitFor(t, "its progress to stay", func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return slices.Contains(api.copyReports["job-1"], kind480.String()+" 50%")
	})

	// The new title's two chunks.
	enc.gate <- struct{}{}
	enc.gate <- struct{}{}
	waitFor(t, "the upgrade to go on", stepIs(copying))
	close(enc.gate)
	h.waitDone(t, 1)
	h.shutdown()
	if len(copyKinds(api.finish("job-1"))) != 2 {
		t.Error("the upgrade finished without its copies")
	}
}

func TestAReopenedJobShowsWhatItsCopiesDo(t *testing.T) {
	for state, want := range map[copyState]cinemav1.DownloadStep{
		copyWaiting:  cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_COPIES,
		copyEncoding: cinemav1.DownloadStep_DOWNLOAD_STEP_COPYING,
	} {
		q := newCopyQueue(t.TempDir(), slog.New(slog.DiscardHandler))
		e := &copyEntry{dir: t.TempDir(), Upgrade: &upgradeJob{}, ready: true, copyView: copyView{state: state}}
		q.entries = []*copyEntry{e}
		l := newLease(upgradeTask("job-1", "link"))
		if !q.open(e, l) || l.currentStep() != want {
			t.Errorf("state %d reopened at %v, want %v", state, l.currentStep(), want)
		}
	}
}

func TestOnlyNewTitlesUseTheBudget(t *testing.T) {
	q := newCopyQueue(filepath.Join(t.TempDir(), "copies"), slog.New(slog.DiscardHandler))
	q.budget = 100
	disk := fakeDisk(1 << 30)
	for _, tt := range []struct {
		name    string
		upgrade bool
		want    bool
	}{
		{"an upgrade over the budget", true, true},
		{"a second upgrade", true, true},
		{"the first new title", false, true},
		{"a second new title", false, false},
		{"an upgrade after them", true, true},
	} {
		video, _ := localFile(t, 100)
		e := &copyEntry{JobID: "job", Bytes: 80}
		if tt.upgrade {
			e.Upgrade, e.Bytes = &upgradeJob{}, 500
		}
		if ok, err := q.take(e, video, nil, disk); err != nil || ok != tt.want {
			t.Errorf("%s: take = %v, %v, want %v", tt.name, ok, err, tt.want)
		}
	}
}

func TestFilesTheAPINeverAsksForAgainAreDropped(t *testing.T) {
	q := newCopyQueue(filepath.Join(t.TempDir(), "copies"), slog.New(slog.DiscardHandler))
	video, _ := localFile(t, 100)
	e := &copyEntry{JobID: "job-1", Copies: []queuedCopy{{Kind: kind720}}, Upgrade: &upgradeJob{}, upgradeState: newUpgradeState()}
	if _, err := q.take(e, video, nil, fakeDisk(1<<30)); err != nil {
		t.Fatal(err)
	}
	q.start(e)
	q.park(e, 10*time.Millisecond)
	if !q.open(e, &lease{expires: timestamppb.Now().AsTime()}) {
		t.Fatal("the upgrade left the queue")
	}
	if _, err := os.Stat(e.path(constants.CopyParkedName)); !os.IsNotExist(err) {
		t.Errorf("an open upgrade is still noted as parked: %v", err)
	}
	time.Sleep(30 * time.Millisecond)
	if q.upgrade("job-1") == nil {
		t.Fatal("dropped an upgrade whose job is open")
	}
	q.park(e, 10*time.Millisecond)
	waitFor(t, "the files to go", func() bool {
		_, err := os.Stat(e.dir)
		return q.upgrade("job-1") == nil && os.IsNotExist(err)
	})
}

func TestARestartDoesNotRestartTheWaitForTheAPI(t *testing.T) {
	dir := stopWithQueuedUpgrade(t, countFetches(t))
	markers, _ := filepath.Glob(filepath.Join(dir, constants.CopyQueueDirName, "*", constants.CopyParkedName))
	if len(markers) != 1 {
		t.Fatalf("%d upgrades are noted as parked, want 1", len(markers))
	}
	load := func(parkedAt time.Time) *copyQueue {
		if err := os.Chtimes(markers[0], parkedAt, parkedAt); err != nil {
			t.Fatal(err)
		}
		q := newCopyQueue(filepath.Join(dir, constants.CopyQueueDirName), slog.New(slog.DiscardHandler))
		q.load(fakeDisk(1 << 30))
		return q
	}
	q := load(time.Now().Add(-constants.CopyMaxAge + time.Hour))
	time.Sleep(30 * time.Millisecond)
	if q.upgrade("job-1") == nil {
		t.Fatal("dropped an upgrade before its time was up")
	}
	q = load(time.Now().Add(-constants.CopyMaxAge))
	waitFor(t, "the files to go", func() bool { return q.upgrade("job-1") == nil })
}
