// Package worker claims download jobs from the API and runs several at once: fetch, store on
// the Gateway, then finish or fail each job, renewing its lease while it works. A finished
// job's subtitles are attached last, and a subtitle that fails never fails the job. Quality copies
// are made in a queue of their own, outside the job slots. While there is no job and no copy to make,
// stored surround tracks get their stereo fallbacks.
package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"connectrpc.com/connect/v2"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/relay"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
	"github.com/lumavault/lumavault/services/downloader/internal/vpn"
)

var (
	errCancelled = errors.New("job cancelled or lease lost")
	errLeaseLate = errors.New("lease expired before it could be renewed")
	errPreempted = errors.New("preempted for a Play now job")
	// errJobFirst stops stereo work once a job is claimed.
	errJobFirst = errors.New("stopped for a claimed job")
	// errNoProgress fails a Play now candidate that stopped fetching new bytes.
	errNoProgress = errors.New("no new bytes")
	// errStorageWaitOver ends a job that waited too long for space. The API has already made it
	// unavailable, so it is not failed.
	errStorageWaitOver = errors.New("storage stayed full too long")
)

// Uploader stores a planned local file on the Gateway with an upload ticket bound to the plan's
// manifest, and returns its object ID. Read writes a stored object to path, once reserve has made
// room for its size.
type Uploader interface {
	Upload(ctx context.Context, path string, plan upload.Plan, ticket string) (string, error)
	Read(ctx context.Context, objectID, ticket, path string, reserve func(ctx context.Context, bytes uint64) error) error
}

// Converter writes a source file's HLS pieces to dir, with the audio track in language first,
// holding one conversion slot for all of it. It calls convert.EnterStage once it holds the slot
// and once the video piece is written. Subtitles writes the source's text subtitles, with loose
// subtitle files under its folder, to WebVTT in dir, and returns the tracks it wrote even when
// some failed. Quality probes the converted pieces. StartCopies prepares the quality copies of a
// converted video in dir. StereoFallback writes the stereo fallback of the stored track src to dst.
// Queue reads how many conversions run and wait.
type Converter interface {
	Convert(ctx context.Context, src, dir, language string) (convert.HLS, error)
	Quality(ctx context.Context, file convert.HLS) (convert.Quality, error)
	Subtitles(ctx context.Context, src, dir string) ([]convert.Subtitle, error)
	StartCopies(ctx context.Context, video, dir string, copies []convert.Copy) (*convert.Copies, error)
	StereoFallback(ctx context.Context, src, dst string) error
	Queue() convert.Queue
}

// SubtitleAttacher adds a WebVTT track to a media file.
type SubtitleAttacher interface {
	Attach(ctx context.Context, mediaFileID string, sub convert.Subtitle) error
}

// Tunnel reports whether traffic leaves through the VPN. Check returns nil only when it does.
// Exit returns where traffic left at the last check, empty when it failed.
type Tunnel interface {
	Check(ctx context.Context) error
	Exit() vpn.Exit
}

// Relay serves Play now files to the player. The torrent fetcher offers it each such file; the
// worker picks the one to serve, reports when it can be served and whether the player is
// stalled, and ends each job's use of the relay.
type Relay interface {
	// Promote picks the fetch, by its folder, whose offered file the job serves.
	Promote(jobID, key string)
	// CandidateReady reports whether a raced candidate's offered file has its start and tail on
	// disk so the race can end early.
	CandidateReady(jobID, key string) bool
	// WaitServable returns once the job serves a file whose start is on disk and has been
	// probed and readied as HLS. The audio track in language plays when the file has one.
	// With checkAudio it fails with relay.ErrWrongAudio when no track is in language.
	WaitServable(ctx context.Context, jobID, language string, checkAudio bool) error
	Stalled(jobID string) bool
	// Drop deletes the job's file at once, after a failed candidate.
	Drop(jobID string)
	// Retire keeps the job's file a while after the job ends, then deletes it.
	Retire(jobID string)
}

// Config sets how the worker paces itself.
type Config struct {
	// Jobs is how many jobs run at once.
	Jobs int
	// Dir holds one temp folder per running job and the copy queue. Run empties all but the queue
	// first.
	Dir string
	// DiskFloorBytes is the scratch space running jobs always leave free on Dir's disk.
	DiskFloorBytes uint64
	// PollInterval is the wait before asking again when the queue was empty.
	PollInterval time.Duration
	// ProgressInterval is how often a running job reports progress when nothing changed, which
	// renews its lease.
	ProgressInterval time.Duration
	// CheckInterval is how often a running job looks for changes to report. Defaults to
	// DefaultCheckInterval when unset.
	CheckInterval time.Duration
	// RaceWindow and PlayNowStallTimeout default to the constants when unset.
	RaceWindow          time.Duration
	PlayNowStallTimeout time.Duration
	// RetryBackoff and RetryBackoffMax bound the claim pause after a retryable failure, and
	// default to the constants when unset.
	RetryBackoff    time.Duration
	RetryBackoffMax time.Duration
	// FinishRetryDelays are the waits between finish tries, defaulting to the constants when nil.
	FinishRetryDelays []time.Duration
	// StereoPollInterval is the wait before asking for stereo work again when there was none,
	// defaulting to the constant when unset.
	StereoPollInterval time.Duration
	// Relay serves Play now jobs, nil when the worker serves none.
	Relay Relay
}

// activeJob tracks one running job so a Play now claim can preempt a job that does not serve
// from the relay when all slots are busy.
type activeJob struct {
	id        string
	mode      cinemav1.RequestMode
	startedAt time.Time
	lease     *lease
	cancel    context.CancelCauseFunc
	done      chan struct{}
}

// Worker runs download jobs.
type Worker struct {
	api       cinemav1connect.CinemaSourcesServiceClient
	uploader  Uploader
	fetcher   fetch.Fetcher
	converter Converter
	subtitles SubtitleAttacher
	tunnel    Tunnel
	disk      *tempdisk.Disk
	cfg       Config
	log       *slog.Logger

	runningMu sync.Mutex
	running   map[string]*activeJob
	// stopStereo ends the stereo work going on, nil when there is none. runningMu guards it.
	stopStereo context.CancelCauseFunc
	slotFreed  chan struct{}
	backoff    *backoff
	claimLog   *claimProblem

	copies *copyQueue
	// startCopies is the converter's StartCopies, which tests replace.
	startCopies func(ctx context.Context, video, dir string, copies []convert.Copy) (copyRun, error)
}

// New returns a Worker.
func New(api cinemav1connect.CinemaSourcesServiceClient, uploader Uploader, fetcher fetch.Fetcher, converter Converter, subtitles SubtitleAttacher, tunnel Tunnel, cfg Config, log *slog.Logger) *Worker {
	if cfg.RaceWindow <= 0 {
		cfg.RaceWindow = constants.RaceWindow
	}
	if cfg.CheckInterval <= 0 {
		cfg.CheckInterval = DefaultCheckInterval
	}
	if cfg.FinishRetryDelays == nil {
		cfg.FinishRetryDelays = constants.FinishRetryDelays
	}
	if cfg.PlayNowStallTimeout <= 0 {
		cfg.PlayNowStallTimeout = constants.PlayNowStallTimeout
	}
	if cfg.RetryBackoff <= 0 {
		cfg.RetryBackoff = constants.RetryBackoffMin
	}
	if cfg.RetryBackoffMax <= 0 {
		cfg.RetryBackoffMax = constants.RetryBackoffMax
	}
	if cfg.StereoPollInterval <= 0 {
		cfg.StereoPollInterval = constants.StereoPollInterval
	}
	return &Worker{
		api: api, uploader: uploader, fetcher: fetcher, converter: converter, subtitles: subtitles, tunnel: tunnel,
		disk: tempdisk.New(cfg.Dir, cfg.DiskFloorBytes), cfg: cfg, log: log,
		running:   map[string]*activeJob{},
		slotFreed: make(chan struct{}, 1),
		backoff:   &backoff{min: cfg.RetryBackoff, max: cfg.RetryBackoffMax},
		claimLog:  newClaimProblem(log, constants.ClaimFailureReminder),
		copies:    newCopyQueue(filepath.Join(cfg.Dir, constants.CopyQueueDirName), log),
		startCopies: func(ctx context.Context, video, dir string, copies []convert.Copy) (copyRun, error) {
			run, err := converter.StartCopies(ctx, video, dir, copies)
			if err != nil {
				return nil, err
			}
			return run, nil
		},
	}
}

// Run deletes temp files a crash left behind, carries on with the copies still queued, then claims
// and runs jobs until ctx is cancelled, and waits for running jobs to stop. It claims nothing
// while the tunnel is down.
// When all slots are full of When ready jobs, it still polls for Play now jobs and preempts
// one When ready job to make room. Jobs stopped by shutdown are not failed but handed back, so
// the API queues them again at once.
func (w *Worker) Run(ctx context.Context) {
	if err := tempdisk.Sweep(w.cfg.Dir, constants.CopyQueueDirName); err != nil {
		w.log.Warn("could not delete leftover temp files", "dir", w.cfg.Dir, "err", err)
	}
	slots := make(chan struct{}, w.cfg.Jobs)
	var wg sync.WaitGroup
	defer wg.Wait()
	w.copies.load(w.disk)
	wg.Go(func() { w.runCopies(ctx) })
	wg.Go(func() { w.runUpgradeCopies(ctx) })
	wg.Go(func() { w.runStereo(ctx) })
	for {
		var task *cinemav1.DownloadTask
		select {
		case slots <- struct{}{}:
			task = w.claim(ctx, false)
			if task == nil {
				<-slots
				if !waitPoll(ctx, w.cfg.PollInterval, nil) {
					return
				}
				continue
			}
		case <-ctx.Done():
			return
		default:
			if !w.hasPreemptable() {
				select {
				case slots <- struct{}{}:
					<-slots
					continue
				case <-ctx.Done():
					return
				}
			}
			if !waitPoll(ctx, w.cfg.PollInterval, w.slotFreed) {
				return
			}
			if len(slots) < cap(slots) {
				continue
			}
			task = w.claim(ctx, true)
			if task == nil {
				continue
			}
			w.preemptOne(ctx)
			select {
			case slots <- struct{}{}:
			case <-ctx.Done():
				return
			}
		}

		jobCtx, stop := context.WithCancelCause(ctx)
		lease := newLease(task)
		lease.relayed = w.cfg.Relay != nil && relay.Serves(task.GetMode())
		active := &activeJob{
			id:        task.GetJobId(),
			mode:      task.GetMode(),
			startedAt: time.Now(),
			lease:     lease,
			cancel:    stop,
			done:      make(chan struct{}),
		}
		w.registerJob(active)
		wg.Go(func() {
			defer func() {
				stop(nil)
				w.unregisterJob(active.id)
				<-slots
				close(active.done)
				select {
				case w.slotFreed <- struct{}{}:
				default:
				}
			}()
			w.runJob(ctx, &wg, task, jobCtx, stop, lease)
		})
	}
}

func waitPoll(ctx context.Context, d time.Duration, wake <-chan struct{}) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-wake:
		return true
	case <-ctx.Done():
		return false
	}
}

// registerJob counts j as running and stops any stereo work, which j does not wait for.
func (w *Worker) registerJob(j *activeJob) {
	w.runningMu.Lock()
	w.running[j.id] = j
	if w.stopStereo != nil {
		w.stopStereo(errJobFirst)
	}
	w.runningMu.Unlock()
}

func (w *Worker) unregisterJob(id string) {
	w.runningMu.Lock()
	delete(w.running, id)
	w.runningMu.Unlock()
}

func (w *Worker) hasPreemptable() bool {
	w.runningMu.Lock()
	defer w.runningMu.Unlock()
	for _, j := range w.running {
		if !relay.Serves(j.mode) {
			return true
		}
	}
	return false
}

// preemptOne cancels the job not served from the relay with the least downloaded progress
// (newest on ties) and waits for it to free its slot.
func (w *Worker) preemptOne(ctx context.Context) {
	w.runningMu.Lock()
	var victim *activeJob
	var victimBytes uint64
	for _, j := range w.running {
		if relay.Serves(j.mode) {
			continue
		}
		downloaded, _ := j.lease.progress()
		if victim == nil || downloaded < victimBytes || (downloaded == victimBytes && j.startedAt.After(victim.startedAt)) {
			victim, victimBytes = j, downloaded
		}
	}
	w.runningMu.Unlock()
	if victim == nil {
		return
	}
	w.log.Info("preempting when_ready job for play now", "job", victim.id)
	victim.cancel(errPreempted)
	select {
	case <-victim.done:
	case <-ctx.Done():
	}
}

// claim asks the API for a job, but only while the tunnel is up: the API stays reachable when
// the tunnel drops, and a claimed job could then only fail. It also claims nothing while paused
// after a retryable failure. It returns nil when there is no job or the claim failed, and logs
// failures through claimLog so an outage does not log on every poll.
func (w *Worker) claim(ctx context.Context, asapOnly bool) *cinemav1.DownloadTask {
	if err := w.tunnel.Check(ctx); err != nil {
		if ctx.Err() == nil {
			w.claimLog.failed(fmt.Errorf("%w: %w", errTunnelDown, err))
		}
		return nil
	}
	if w.backoff.paused() {
		return nil
	}
	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	defer cancel()
	res, err := w.api.ClaimDownloadJob(rpcCtx, &cinemav1.ClaimDownloadJobRequest{AsapOnly: asapOnly, Downloader: w.status()})
	switch {
	case err == nil:
		w.claimLog.ok()
	case ctx.Err() == nil:
		w.claimLog.failed(err)
	}
	return res.GetTask()
}

// runJob tries the task's candidate, and each next candidate the API hands back after a
// failure, until one is stored, the job runs out of candidates, or it is stopped. An upgrade ends
// here once it is in the copy queue, which then keeps its lease and finishes it.
func (w *Worker) runJob(ctx context.Context, wg *sync.WaitGroup, task *cinemav1.DownloadTask, jobCtx context.Context, stop context.CancelCauseFunc, lease *lease) {
	jobID := task.GetJobId()
	log := w.log.With("job", jobID)
	if w.resumeUpgrade(ctx, wg, task, lease, log) {
		return
	}
	dir := filepath.Join(w.cfg.Dir, jobID)
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			log.Warn("could not delete temp folder", "dir", dir, "err", err)
		}
	}()

	if w.cfg.Relay != nil {
		// A job that ends with its file served keeps it for the player a while. Dropped files
		// are gone already, so this does nothing for them.
		defer w.cfg.Relay.Retire(jobID)
	}

	go w.keepLease(jobCtx, stop, jobID, lease, log)

	for {
		attemptCtx, stopAttempt := context.WithCancelCause(jobCtx)
		var done *stored
		var err error
		ready, stopAnnouncing := w.announceServing(attemptCtx, stopAttempt, task, lease)
		if len(task.GetRace()) > 0 {
			log.Info("job started", "racing", len(task.GetRace()))
			done, err = w.race(attemptCtx, task, dir, lease, ready, log)
		} else {
			log.Info("job started", "location", describe(task.GetLocation()))
			done, err = w.attempt(attemptCtx, task, dir, lease, ready, log)
		}
		stopAnnouncing()
		stopAttempt(nil)
		if err == nil {
			// The finished job's lease is gone, so stop renewing it before attaching subtitles.
			stop(nil)
			w.backoff.succeeded()
			if done.queued != nil {
				w.copies.start(done.queued)
				wg.Go(func() { w.holdUpgrade(ctx, done.queued, lease, log) })
				return
			}
			// Shutdown does not cut subtitles short, since the job will not run again to add them.
			subCtx, stopSubs := withShutdownBudget(ctx, constants.ShutdownBudget)
			w.attachSubtitles(subCtx, done, log)
			stopSubs()
			log.Info("job finished", "subtitles", len(done.subtitles))
			return
		}
		if jobCtx.Err() != nil {
			cause := context.Cause(jobCtx)
			switch {
			case ctx.Err() != nil && !errors.Is(cause, errCancelled) && !errors.Is(cause, errLeaseLate):
				// Shutdown hands the job back so it is queued again at once, not after its lease expires.
				w.release(ctx, constants.ShutdownBudget, jobID, lease.token(), log)
			case errors.Is(cause, errPreempted):
				token := lease.token()
				wg.Go(func() {
					w.release(ctx, constants.RPCTimeout, jobID, token, log)
				})
			}
			log.Info("job stopped", "reason", cause)
			return
		}
		if errors.Is(err, errStorageWaitOver) {
			if w.cfg.Relay != nil {
				w.cfg.Relay.Drop(jobID)
			}
			log.Info("job gave up waiting for storage")
			return
		}
		vpnDown := w.tunnel.Check(ctx) != nil
		kind := classify(err, vpnDown)
		log.Warn("candidate failed", "err", err, "kind", kind.wire(), "vpn_down", vpnDown)
		if w.cfg.Relay != nil {
			w.cfg.Relay.Drop(jobID)
		}
		next, ferr := w.fail(ctx, jobID, lease.token(), lease.currentStep(), kind, err)
		if ferr != nil {
			log.Warn("could not report the failure; the lease will expire", "err", ferr)
			return
		}
		if kind == failRetry {
			// A VPN drop already pauses claims until the tunnel is back.
			if !vpnDown {
				log.Info("job requeued; pausing claims", "for", w.backoff.failed())
			} else {
				log.Info("job requeued until the VPN is back")
			}
			return
		}
		if next == nil {
			log.Info("job has no candidate to try now")
			return
		}
		task = next
		lease.reset(task)
	}
}

// attempt fetches one candidate into a fresh temp folder, then stores it.
func (w *Worker) attempt(ctx context.Context, task *cinemav1.DownloadTask, dir string, lease *lease, ready <-chan struct{}, log *slog.Logger) (*stored, error) {
	if err := os.RemoveAll(dir); err != nil {
		return nil, retryable(err)
	}
	srcDir := filepath.Join(dir, constants.SourceDirName)
	if err := os.MkdirAll(srcDir, constants.JobDirPerm); err != nil {
		return nil, retryable(err)
	}
	space := w.disk.Space(srcDir, log)
	defer space.Close()
	w.promote(task, srcDir)
	src, err := w.fetch(ctx, task, srcDir, waitSpace{Space: space, onWait: lease.waitingForDisk}, countWritten{Reporter: lease, space: space}, log)
	lease.fetchEnded()
	if err != nil {
		return nil, err
	}
	if task.GetLocation().GetTorrent() != nil {
		if err := waitReady(ctx, ready); err != nil {
			return nil, err
		}
	}
	return w.store(ctx, task, dir, srcDir, src, space, lease, log)
}

// waitReady waits until the relay probe and first serving announcement finish, so a fast
// download cannot store a file whose probe rejected its video or skip announcing serving.
func waitReady(ctx context.Context, ready <-chan struct{}) error {
	if ready == nil {
		return nil
	}
	select {
	case <-ready:
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		return nil
	case <-ctx.Done():
		return context.Cause(ctx)
	}
}

// fetch gets one candidate's source into srcDir. A Play now candidate fails
// once it fetches no new bytes for the Play now stall timeout, so the next one is tried while
// the viewer waits. Time spent waiting for temp disk space does not count, since a full disk is
// not the source's fault.
func (w *Worker) fetch(ctx context.Context, task *cinemav1.DownloadTask, srcDir string, space fetch.Space, report fetch.Reporter, log *slog.Logger) (string, error) {
	if !relay.Serves(task.GetMode()) {
		return w.fetcher.Fetch(ctx, task, srcDir, space, report)
	}
	fetchCtx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	moved := make(chan struct{}, 1)
	waiting := make(chan bool)
	space = waitSpace{Space: space, onWait: func(on bool) {
		select {
		case waiting <- on:
		case <-fetchCtx.Done():
		}
	}}
	go watchStall(fetchCtx, stop, w.cfg.PlayNowStallTimeout, moved, waiting, log)
	src, err := w.fetcher.Fetch(fetchCtx, task, srcDir, space, &movedReporter{Reporter: report, moved: moved})
	if cause := context.Cause(fetchCtx); err != nil && errors.Is(cause, errNoProgress) {
		return "", cause
	}
	return src, err
}

// movedReporter passes reports on and signals moved whenever the byte count grows.
type movedReporter struct {
	fetch.Reporter
	last  atomic.Uint64
	moved chan<- struct{}
}

func (m *movedReporter) Progress(downloaded, total uint64) {
	m.Reporter.Progress(downloaded, total)
	if downloaded > m.last.Swap(downloaded) {
		select {
		case m.moved <- struct{}{}:
		default:
		}
	}
}

// watchStall stops ctx with errNoProgress once timeout passes with nothing on moved. While
// waiting says the fetch is waiting for temp disk space the check is paused, and it restarts
// with a full timeout once space is held. A wait that outlasts timeout is logged. It returns
// when ctx ends.
func watchStall(ctx context.Context, stop context.CancelCauseFunc, timeout time.Duration, moved <-chan struct{}, waiting <-chan bool, log *slog.Logger) {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	var waitStart time.Time
	longWait := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-moved:
			timer.Reset(timeout)
		case on := <-waiting:
			timer.Reset(timeout)
			if on {
				waitStart, longWait = time.Now(), false
				continue
			}
			if longWait {
				log.Info("got temp disk space", "waited", time.Since(waitStart).Round(time.Second))
			}
			waitStart = time.Time{}
		case <-timer.C:
			if waitStart.IsZero() {
				stop(fmt.Errorf("%w in %s", errNoProgress, timeout))
				return
			}
			longWait = true
			log.Info("waiting for temp disk space", "for", timeout)
		}
	}
}

// stored is a finished job's media file and the subtitle tracks waiting to be attached to it, or the
// queued upgrade that finishes the job later.
type stored struct {
	mediaFileID string
	subtitles   []convert.Subtitle
	queued      *copyEntry
}

// store converts a fetched source to its HLS pieces and probes their quality. A re-download
// converts at low priority, behind every other job. An upgrade that would not beat the stored
// copy fails here, before anything is uploaded. Otherwise it writes the subtitles to WebVTT,
// deletes the source, uploads the pieces, and finishes the job with its quality and audio tracks.
// The video, the audio tracks and the subtitles are each a step that reports its own progress.
// A new title's video then moves to the copy queue, which makes its quality copies after the job. An
// upgrade or re-download with copies to make moves there before the upload, and finishes from there.
func (w *Worker) store(ctx context.Context, task *cinemav1.DownloadTask, dir, srcDir, src string, space *tempdisk.Space, lease *lease, log *slog.Logger) (*stored, error) {
	lease.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_CONVERSION)
	space.WritingCopy(dir)
	convertCtx := ctx
	if task.GetKind() == cinemav1.DownloadJobKind_DOWNLOAD_JOB_KIND_REDOWNLOAD {
		convertCtx = convert.WithPriority(ctx, convert.PriorityRedownload)
	}
	convertCtx = convert.WithProgress(convertCtx, lease.converted)
	staged := convert.WithStages(convertCtx, func(s convert.Stage) {
		switch s {
		case convert.StageEncoding:
			lease.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_CONVERTING)
		case convert.StageAudio:
			lease.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_CONVERTING_AUDIO)
		}
	})
	hls, err := w.converter.Convert(staged, src, filepath.Join(dir, constants.HLSDirName), task.GetAudioLanguage())
	if err != nil {
		return nil, fmt.Errorf("convert: %w", err)
	}
	probed, err := w.converter.Quality(ctx, hls)
	if err != nil {
		return nil, fmt.Errorf("probe: %w", err)
	}
	quality := storedQuality(probed)
	if base := task.GetUpgrade(); base != nil {
		if err := checkUpgrade(base, quality); err != nil {
			return nil, err
		}
	}
	copies := w.planCopies(ctx, task, hls, probed, lease, log)
	lease.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_EXTRACTING_SUBTITLES)
	subs, err := w.converter.Subtitles(convertCtx, src, filepath.Join(dir, constants.SubtitlesDirName))
	if err != nil {
		log.Warn("some subtitles could not be extracted", "kept", len(subs), "err", err)
	}
	if err := os.RemoveAll(srcDir); err != nil {
		return nil, retryable(err)
	}
	space.ReleaseSource()

	finish := &cinemav1.FinishDownloadJobRequest{
		JobId: task.GetJobId(), Filename: convertedName(src), Quality: quality, ConversionRuleVersion: constants.ConversionRuleVersion,
	}
	for _, t := range hls.Tracks {
		finish.AudioTracks = append(finish.AudioTracks, &cinemav1.DownloadedAudioTrack{
			StreamIndex: uint32(t.StreamIndex), Language: t.Language, Label: t.Label,
			Codec: t.Codec, Channels: uint32(t.Channels), IsDefault: t.Default,
		})
	}
	if len(copies) > 0 && replacesFile(task) {
		queued, err := w.queueUpgrade(task, finish, hls, probed.Duration, copies, subs, log)
		if err != nil {
			return nil, retryable(err)
		}
		return &stored{queued: queued}, nil
	}

	lease.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_SAVING)
	plans, err := planFiles(savedFiles(hls), nil, lease)
	if err != nil {
		return nil, retryable(err)
	}
	lease.savingPhase(cinemav1.SavingPhase_SAVING_PHASE_UPLOADING, plans.total)
	put := func(p string) (string, error) {
		return w.upload(ctx, task.GetJobId(), p, cinemav1.CopyKind_COPY_KIND_UNSPECIFIED, plans.byPath[p], lease, log)
	}
	if finish.HlsVideoObjectId, err = put(hls.VideoPath); err != nil {
		return nil, err
	}
	for i, t := range hls.Tracks {
		track := finish.AudioTracks[i]
		if track.ObjectId, err = put(t.Path); err != nil {
			return nil, err
		}
		if t.FallbackPath != "" {
			if track.AacFallbackObjectId, err = put(t.FallbackPath); err != nil {
				return nil, err
			}
		}
	}

	// Once the objects exist, finishing beats leaving them unclaimed, so shutdown gives it a
	// short budget instead of cutting it off. A cancelled job is still refused by the API.
	finish.LeaseToken = lease.token()
	queued := w.queueCopies(finish, hls.VideoPath, probed, copies, log)
	res, err := finishWithRetry(ctx, w.api, finish, w.cfg.FinishRetryDelays, constants.FinishShutdownBudget, log)
	if queued != nil {
		if err != nil || res.GetDuplicate() {
			w.copies.remove(queued)
		} else {
			w.copies.start(queued)
		}
	}
	if err != nil {
		return nil, retryable(err)
	}
	if res.GetDuplicate() {
		// The title kept its own file, and these subtitles are timed for the one it refused.
		subs = nil
	}
	return &stored{mediaFileID: res.GetMediaFileId(), subtitles: subs}, nil
}

// savedFiles lists every file a job stores, in the order they are uploaded.
func savedFiles(hls convert.HLS) []string {
	files := []string{hls.VideoPath}
	for _, t := range hls.Tracks {
		files = append(files, t.Path)
		if t.FallbackPath != "" {
			files = append(files, t.FallbackPath)
		}
	}
	return files
}

// plannedFiles are the job's files hashed for upload, and their total size.
type plannedFiles struct {
	byPath map[string]upload.Plan
	total  uint64
}

// planFiles hashes every file before any upload, since each ticket is bound to its file's
// manifest, and reports the bytes hashed as the Saving step's hashing pass. files, when set, has the
// copy queue's file that each path counts toward.
func planFiles(paths []string, files map[string]*fileSave, lease *lease) (plannedFiles, error) {
	out := plannedFiles{byPath: make(map[string]upload.Plan, len(paths))}
	for _, p := range paths {
		info, err := os.Stat(p)
		if err != nil {
			return plannedFiles{}, err
		}
		out.total += uint64(info.Size())
	}
	lease.savingPhase(cinemav1.SavingPhase_SAVING_PHASE_HASHING, out.total)
	for _, p := range paths {
		lease.savingFile(files[p])
		plan, err := upload.PlanFile(p, lease.saved)
		if err != nil {
			return plannedFiles{}, err
		}
		out.byPath[p] = plan
	}
	return out, nil
}

// upload gets an upload ticket for one of the job's planned files, or for a quality copy when kind
// is set, and stores it. When the ticket or the upload is refused for space, it keeps the file and
// the lease, tells the API, and tries again at the time the API gives, without failing the attempt.
// It returns errStorageWaitOver once the API gives up, on the job or just on the copy.
func (w *Worker) upload(ctx context.Context, jobID, path string, kind cinemav1.CopyKind, plan upload.Plan, lease *lease, log *slog.Logger) (string, error) {
	start := lease.savedBytes()
	ctx = upload.WithProgress(ctx, lease.saved)
	for {
		lease.rewindSaved(start)
		objectID, err := w.uploadOnce(ctx, jobID, path, kind, plan, lease)
		if err == nil || !isNoSpace(err) || ctx.Err() != nil {
			return objectID, retryable(err)
		}
		lease.pauseFile()
		retryAt, gaveUp, werr := w.waitForStorage(ctx, jobID, lease.token(), kind, err)
		if werr != nil {
			return "", retryable(fmt.Errorf("%w; could not report the wait for storage: %w", err, werr))
		}
		if gaveUp {
			return "", errStorageWaitOver
		}
		log.Info("storage is full; waiting to upload again", "retry_at", retryAt, "err", err)
		if err := sleepUntil(ctx, retryAt); err != nil {
			return "", err
		}
	}
}

// uploadOnce makes one try. The API holds room for every ticket it grants for a quality copy until the
// job ends, so tries at a copy share one.
func (w *Worker) uploadOnce(ctx context.Context, jobID, path string, kind cinemav1.CopyKind, plan upload.Plan, lease *lease) (string, error) {
	if ticket := lease.copyTicket(kind); ticket != "" {
		return w.uploader.Upload(ctx, path, plan, ticket)
	}
	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	prepared, err := w.api.PrepareDownloadUpload(rpcCtx, &cinemav1.PrepareDownloadUploadRequest{
		JobId: jobID, LeaseToken: lease.token(), SizeBytes: uint64(plan.SizeBytes), ManifestHash: plan.ManifestHash(), CopyKind: kind,
	})
	cancel()
	if err != nil {
		return "", err
	}
	if kind != cinemav1.CopyKind_COPY_KIND_UNSPECIFIED {
		lease.keepCopyTicket(kind, prepared.GetUploadTicket())
	}
	return w.uploader.Upload(ctx, path, plan, prepared.GetUploadTicket())
}

// isNoSpace reports a refusal for space: the API's resource_exhausted for the ticket, or the
// Gateway's for the upload.
func isNoSpace(err error) bool {
	return errors.Is(err, upload.ErrNoSpace) || connect.CodeOf(err) == connect.CodeResourceExhausted
}

func (w *Worker) waitForStorage(ctx context.Context, jobID, token string, kind cinemav1.CopyKind, cause error) (retryAt time.Time, gaveUp bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	defer cancel()
	res, err := w.api.WaitForStorage(ctx, &cinemav1.WaitForStorageRequest{
		JobId: jobID, LeaseToken: token, Error: cause.Error(), CopyKind: kind,
	})
	if err != nil {
		return time.Time{}, false, err
	}
	return res.GetRetryAt().AsTime(), res.GetGaveUp(), nil
}

// sleepUntil waits until t, or returns the cause once ctx ends.
func sleepUntil(ctx context.Context, t time.Time) error {
	timer := time.NewTimer(time.Until(t))
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return context.Cause(ctx)
	}
}

// attachSubtitles adds each subtitle track to the finished job's media file. A track that
// fails is logged and skipped, since the title already plays without it.
func (w *Worker) attachSubtitles(ctx context.Context, done *stored, log *slog.Logger) {
	for _, sub := range done.subtitles {
		if ctx.Err() != nil {
			return
		}
		if err := w.subtitles.Attach(ctx, done.mediaFileID, sub); err != nil {
			log.Warn("could not attach a subtitle", "file", filepath.Base(sub.Path), "language", sub.Language, "err", err)
		}
	}
}

func (w *Worker) fail(ctx context.Context, jobID, token string, step cinemav1.DownloadStep, kind failureKind, cause error) (*cinemav1.DownloadTask, error) {
	ctx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	defer cancel()
	res, err := w.api.FailDownloadJob(ctx, &cinemav1.FailDownloadJobRequest{
		JobId: jobID, LeaseToken: token, Error: cause.Error(), Step: step, Kind: kind.wire(),
	})
	return res.GetNext(), err
}

// release puts the job back in the queue without counting a failed attempt. It runs even after
// shutdown starts, bounded by timeout.
func (w *Worker) release(ctx context.Context, timeout time.Duration, jobID, token string, log *slog.Logger) {
	rpcCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), timeout)
	defer cancel()
	if _, err := w.api.ReleaseDownloadJob(rpcCtx, &cinemav1.ReleaseDownloadJobRequest{
		JobId: jobID, LeaseToken: token,
	}); err != nil {
		log.Warn("could not release the job; its lease will expire", "err", err)
		return
	}
	log.Info("job released")
}

// promote tells the relay to serve the file a Play now fetch into dir
// offers: the plain candidate's, or a race winner's.
func (w *Worker) promote(task *cinemav1.DownloadTask, dir string) {
	if w.cfg.Relay != nil && relay.Serves(task.GetMode()) {
		w.cfg.Relay.Promote(task.GetJobId(), dir)
	}
}

// announceServing tells the API, in the background, once the relay can serve a Play now
// candidate's file, so it hands out links. If the probe rejects the file (for example video
// that needs re-encoding or lacks the chosen audio), it cancels the attempt via failAttempt so
// the next candidate is tried. The returned channel closes once probing and the first announcement attempt finish; call stop
// when the candidate ends.
func (w *Worker) announceServing(ctx context.Context, failAttempt context.CancelCauseFunc, task *cinemav1.DownloadTask, l *lease) (ready <-chan struct{}, stop func()) {
	if w.cfg.Relay == nil || !relay.Serves(task.GetMode()) {
		return nil, func() {}
	}
	ch := make(chan struct{})
	ctx, stop = context.WithCancel(ctx)
	go w.startServing(ctx, failAttempt, task, l, ch)
	return ch, stop
}

// startServing waits for the relay to probe the file, then calls StartServingDownload,
// retrying on the progress timer until the call gets through or ctx ends.
func (w *Worker) startServing(ctx context.Context, failAttempt context.CancelCauseFunc, task *cinemav1.DownloadTask, l *lease, ready chan<- struct{}) {
	var once sync.Once
	markReady := func() { once.Do(func() { close(ready) }) }
	defer markReady()

	jobID := task.GetJobId()
	if err := w.cfg.Relay.WaitServable(ctx, jobID, task.GetAudioLanguage(), task.GetCheckAudio()); err != nil {
		if ctx.Err() == nil {
			failAttempt(err)
		}
		return
	}
	for {
		rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
		_, err := w.api.StartServingDownload(rpcCtx, &cinemav1.StartServingDownloadRequest{
			JobId: jobID, LeaseToken: l.token(),
		})
		cancel()
		if err == nil {
			l.servingStarted()
		}
		markReady()
		if err == nil || ctx.Err() != nil {
			return
		}
		w.log.Warn("could not report the file is ready to serve", "job", jobID, "err", err)
		select {
		case <-time.After(w.cfg.ProgressInterval):
		case <-ctx.Done():
			return
		}
	}
}

// convertedName is the name the library shows for a converted source: the source's own with an
// MP4 extension. A torrent can name its file anything, and the API refuses a finish whose name
// holds a path separator or is too long, so both are fixed here.
func convertedName(src string) string {
	base := filepath.Base(src)
	stem := strings.ReplaceAll(strings.TrimSuffix(base, filepath.Ext(base)), `\`, "_")
	stem = stem[:min(len(stem), constants.MaxFilenameLength-len(constants.ConvertedExt))]
	// Also drops a character the cut split in two.
	stem = strings.TrimSpace(strings.ToValidUTF8(stem, ""))
	if stem == "" {
		stem = constants.DefaultSourceName
	}
	return stem + constants.ConvertedExt
}

func describe(loc *cinemav1.DownloadLocation) string {
	if t := loc.GetTorrent(); t != nil {
		return "torrent " + t.GetInfoHash()
	}
	if loc.GetHttpsUrl() != "" {
		return "https"
	}
	return "unknown"
}
