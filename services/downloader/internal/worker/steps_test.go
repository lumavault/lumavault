package worker

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
)

const (
	stepConnecting  = "step:DOWNLOAD_STEP_CONNECTING"
	stepDownloading = "step:DOWNLOAD_STEP_DOWNLOADING"
	stepWaitingConv = "step:DOWNLOAD_STEP_WAITING_FOR_CONVERSION"
	stepConverting  = "step:DOWNLOAD_STEP_CONVERTING"
	stepAudio       = "step:DOWNLOAD_STEP_CONVERTING_AUDIO"
	stepSubtitles   = "step:DOWNLOAD_STEP_EXTRACTING_SUBTITLES"
	stepSaving      = "step:DOWNLOAD_STEP_SAVING"
	stepPreparing   = "step:DOWNLOAD_STEP_PREPARING_PLAYBACK"
)

// gatedFetcher holds each phase of a fetch until the API has seen its step, so every step is
// reported however fast the job runs. It reports a file choice like a torrent fetch.
type gatedFetcher struct {
	t     *testing.T
	api   *fakeAPI
	local localFetcher
}

func (g gatedFetcher) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	waitFor(g.t, "the connecting step", func() bool { return g.api.sawStep(task.GetJobId(), cinemav1.DownloadStep_DOWNLOAD_STEP_CONNECTING) })
	report.FileChosen(&cinemav1.TorrentFileChoice{
		Files:       []*cinemav1.TorrentFile{{Index: 0, Path: "movie.mkv", SizeBytes: 10}},
		ChosenIndex: 0,
		Reason:      cinemav1.FileChoiceReason_FILE_CHOICE_REASON_LARGEST_VIDEO,
	})
	report.Progress(1, 10)
	waitFor(g.t, "the downloading step", func() bool { return g.api.sawStep(task.GetJobId(), cinemav1.DownloadStep_DOWNLOAD_STEP_DOWNLOADING) })
	return g.local.Fetch(ctx, task, dir, space, report)
}

// gatedConverter takes its slot once the API has seen the job wait for one, and moves past each
// stage once the API has seen its step.
type gatedConverter struct {
	copyConverter
	t     *testing.T
	api   *fakeAPI
	jobID string
}

func (g gatedConverter) Convert(ctx context.Context, src, dir, language string) (convert.HLS, error) {
	g.waitStep(cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_CONVERSION)
	staged := convert.WithStages(ctx, func(s convert.Stage) {
		convert.EnterStage(ctx, s)
		if s == convert.StageEncoding {
			g.waitStep(cinemav1.DownloadStep_DOWNLOAD_STEP_CONVERTING)
		} else {
			g.waitStep(cinemav1.DownloadStep_DOWNLOAD_STEP_CONVERTING_AUDIO)
		}
	})
	return g.copyConverter.Convert(staged, src, dir, language)
}

func (g gatedConverter) Subtitles(ctx context.Context, src, dir string) ([]convert.Subtitle, error) {
	g.waitStep(cinemav1.DownloadStep_DOWNLOAD_STEP_EXTRACTING_SUBTITLES)
	return g.copyConverter.Subtitles(ctx, src, dir)
}

func (g gatedConverter) waitStep(step cinemav1.DownloadStep) {
	waitFor(g.t, step.String(), func() bool { return g.api.sawStep(g.jobID, step) })
}

// gateSaving holds the upload until the API has seen the saving step.
func gateSaving(t *testing.T, api *fakeAPI) {
	api.onPrepare = func(jobID string) {
		waitFor(t, "the saving step", func() bool { return api.sawStep(jobID, cinemav1.DownloadStep_DOWNLOAD_STEP_SAVING) })
	}
}

func TestWhenReadyJobReportsStepsInOrder(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "link"))
	gateSaving(t, api)
	h := start(t, api, gatedFetcher{t, api, localFetcher{path}}, 1, options{converter: gatedConverter{t: t, api: api, jobID: "job-1"}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got, want := api.events["job-1"], []string{stepConnecting, stepDownloading, stepWaitingConv, stepConverting, stepAudio, stepSubtitles, stepSaving}; !slices.Equal(got, want) {
		t.Errorf("steps = %v, want %v", got, want)
	}
	if got := api.choices["job-1"]; len(got) != 1 || got[0].GetCandidateIndex() != 0 || got[0].GetReason() != cinemav1.FileChoiceReason_FILE_CHOICE_REASON_LARGEST_VIDEO {
		t.Errorf("file choices = %v, want the one choice sent once", got)
	}
}

// playNowFetcher reports the start of the file, holds until the API has seen getting ready to
// play, lets the relay serve, and holds again until downloading is reported once more.
type playNowFetcher struct {
	t        *testing.T
	api      *fakeAPI
	servable chan struct{}
	local    localFetcher
}

func (p playNowFetcher) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space fetch.Space, report fetch.Reporter) (string, error) {
	id := task.GetJobId()
	total := uint64(4 * constants.RelayServableBytes)
	waitFor(p.t, "the connecting step", func() bool { return p.api.sawStep(id, cinemav1.DownloadStep_DOWNLOAD_STEP_CONNECTING) })
	report.Progress(1, total)
	waitFor(p.t, "the downloading step", func() bool { return p.api.sawStep(id, cinemav1.DownloadStep_DOWNLOAD_STEP_DOWNLOADING) })
	report.Progress(constants.RelayServableBytes, total)
	waitFor(p.t, "the preparing step", func() bool { return p.api.sawStep(id, cinemav1.DownloadStep_DOWNLOAD_STEP_PREPARING_PLAYBACK) })
	close(p.servable)
	waitFor(p.t, "downloading again once served", func() bool {
		p.api.mu.Lock()
		defer p.api.mu.Unlock()
		events := p.api.events[id]
		return len(events) > 0 && events[len(events)-1] == stepDownloading && p.api.serving[id] > 0
	})
	return p.local.Fetch(ctx, task, dir, space, report)
}

func TestPlayNowJobReportsStepsInOrder(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(asap(task("job-1", "link")))
	gateSaving(t, api)
	fr := &fakeRelay{servable: make(chan struct{})}
	h := start(t, api, playNowFetcher{t, api, fr.servable, localFetcher{path}}, 1, options{
		relay:     fr,
		converter: gatedConverter{t: t, api: api, jobID: "job-1"},
	})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := []string{stepConnecting, stepDownloading, stepPreparing, stepDownloading, stepWaitingConv, stepConverting, stepAudio, stepSubtitles, stepSaving}
	if got := api.events["job-1"]; !slices.Equal(got, want) {
		t.Errorf("steps = %v, want %v", got, want)
	}
}

func TestPlayNowRaceReportsStepsInOrder(t *testing.T) {
	// The winner keeps fetching for about 200ms after the 100ms window, long enough to report
	// downloading before it converts.
	api := newFakeAPI(raceTask("job-1", "dead", "5ms"))
	gateSaving(t, api)
	h := start(t, api, pacedFetcher{size: 60 * 4096, steps: 60}, 1, options{
		raceWindow: 100 * time.Millisecond,
		converter:  gatedConverter{t: t, api: api, jobID: "job-1"},
	})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	// The race stays connecting until it has a winner.
	if got, want := api.events["job-1"], []string{stepConnecting, "winner", stepDownloading, stepWaitingConv, stepConverting, stepAudio, stepSubtitles, stepSaving}; !slices.Equal(got, want) {
		t.Errorf("events = %v, want %v", got, want)
	}
}

func TestRaceReportsStatsForEveryRacer(t *testing.T) {
	// Candidate 2 never sends data and candidate 3 fails at once.
	api := newFakeAPI(raceTask("job-1", "60ms", "20ms", "dead", "broken"))
	h := start(t, api, pacedFetcher{size: 40 * 4096, steps: 40}, 1, options{raceWindow: 400 * time.Millisecond})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	racers := api.racers["job-1"]
	if len(racers) != 4 {
		t.Fatalf("reported %d racers, want 4", len(racers))
	}
	for i, r := range racers {
		if r.GetCandidateIndex() != uint32(i) {
			t.Errorf("racer %d has candidate index %d", i, r.GetCandidateIndex())
		}
	}
	for _, i := range []int{0, 1} {
		r := racers[i]
		if r.GetDownloadedBytes() == 0 || r.FirstByteMs == nil || r.GetBytesPerSecond() == 0 || r.GetError() != "" {
			t.Errorf("racer %d = %v, want bytes, a first byte time, a speed, and no error", i, r)
		}
	}
	if racers[1].GetBytesPerSecond() <= racers[0].GetBytesPerSecond() {
		t.Errorf("winner speed %d not above loser speed %d", racers[1].GetBytesPerSecond(), racers[0].GetBytesPerSecond())
	}
	if r := racers[2]; r.GetDownloadedBytes() != 0 || r.FirstByteMs != nil || r.GetError() != "" {
		t.Errorf("silent racer = %v, want no bytes, no first byte, and no error", r)
	}
	if r := racers[3]; r.GetError() == "" || r.FirstByteMs != nil {
		t.Errorf("broken racer = %v, want its error and no first byte", r)
	}
}

// failingConverter fails every conversion.
type failingConverter struct{ copyConverter }

func (failingConverter) Convert(ctx context.Context, _, _, _ string) (convert.HLS, error) {
	convert.EnterStage(ctx, convert.StageEncoding)
	return convert.HLS{}, errors.New("bad video")
}

func TestFailedAttemptReportsItsStep(t *testing.T) {
	path, _ := localFile(t, 1000)
	stuck := task("job-1", "dead")
	stuck.Mode = cinemav1.RequestMode_REQUEST_MODE_ASAP
	api := newFakeAPI(stuck)
	api.nextTasks["job-1"] = []*cinemav1.DownloadTask{task("job-1", "good")}
	fetcher := byURL{"dead": pacedFetcher{size: 4096, steps: 4}, "good": localFetcher{path}}
	h := start(t, api, fetcher, 1, options{playNowStall: 50 * time.Millisecond, converter: failingConverter{}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := []cinemav1.DownloadStep{cinemav1.DownloadStep_DOWNLOAD_STEP_CONNECTING, cinemav1.DownloadStep_DOWNLOAD_STEP_CONVERTING}
	if got := api.failSteps["job-1"]; !slices.Equal(got, want) {
		t.Errorf("failed in steps %v, want %v", got, want)
	}
}
