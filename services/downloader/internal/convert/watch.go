package convert

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrStalled marks an ffmpeg or ffprobe run that was stopped because it made no progress, which
// points at the machine, such as a hung disk, rather than at the file.
var ErrStalled = errors.New("stopped making progress")

// limits are the stall rules for one run, and the length of film one chunk of a copy covers. Tests
// shorten them.
type limits struct {
	stall     time.Duration
	endBase   time.Duration
	endPerGiB time.Duration
	probe     time.Duration
	ocr       time.Duration
	copyChunk time.Duration
}

var defaultLimits = limits{
	stall:     constants.FFmpegStallTimeout,
	endBase:   constants.FFmpegEndBase,
	endPerGiB: constants.FFmpegEndPerGiB,
	probe:     constants.FFprobeTimeout,
	ocr:       constants.OCRTrackTimeout,
	copyChunk: constants.CopyChunkLength,
}

// watch says how to judge one ffmpeg run's progress. duration is the source's length, or zero
// when unknown; sizeOf is the file whose size sets the end deadline. report, when set, hears how
// far into the source each change in progress is. A background run gives way to everything else.
type watch struct {
	duration   time.Duration
	sizeOf     string
	report     func(done time.Duration)
	background bool
}

// ProgressFunc hears how far the conversion's current step is through its work, and the work's
// length, both counted in source time. It hears two zeros once the step's measured work ends.
type ProgressFunc func(done, length time.Duration)

// progressKey carries the ProgressFunc of a context made by WithProgress.
type progressKey struct{}

// WithProgress returns a context whose conversion reports the progress of writing the video, the
// audio tracks and the text subtitles to f. A source of unknown length reports nothing.
func WithProgress(ctx context.Context, f ProgressFunc) context.Context {
	return context.WithValue(ctx, progressKey{}, f)
}

// runsProgress reports a step made of several ffmpeg runs over the same source as one piece of
// work, in which each run counts the source's length once.
type runsProgress struct {
	report  ProgressFunc
	length  time.Duration
	runs    int
	started int
}

// newRunsProgress starts a step of runs ffmpeg runs over a source of length. It reports nothing
// when ctx has no ProgressFunc or the length is unknown.
func newRunsProgress(ctx context.Context, length time.Duration, runs int) *runsProgress {
	p := &runsProgress{length: length, runs: runs}
	if length > 0 {
		p.report, _ = ctx.Value(progressKey{}).(ProgressFunc)
	}
	return p
}

// next returns the report for the watch of the step's next run, or nil when nothing is reported.
// It never reports less than before: a subtitle run's time is the end of its last cue, which
// falls back after a long cue.
func (p *runsProgress) next() func(time.Duration) {
	if p.report == nil {
		return nil
	}
	before := time.Duration(p.started) * p.length
	p.started++
	var furthest time.Duration
	return func(done time.Duration) {
		furthest = max(furthest, min(done, p.length))
		p.report(before+furthest, time.Duration(p.runs)*p.length)
	}
}

// end tells the ProgressFunc that the step's measured work is over.
func (p *runsProgress) end() {
	if p.report != nil {
		p.report(0, 0)
	}
}

// Stage is a point a conversion reaches that the job shows as a step of its own.
type Stage int

const (
	// StageEncoding starts once the conversion holds a slot.
	StageEncoding Stage = iota + 1
	// StageAudio starts once the video piece is written, while the audio pieces are.
	StageAudio
)

// StageFunc hears each stage a conversion reaches.
type StageFunc func(Stage)

// stageKey carries the StageFunc of a context made by WithStages.
type stageKey struct{}

// WithStages returns a context whose conversion tells f each stage it reaches.
func WithStages(ctx context.Context, f StageFunc) context.Context {
	return context.WithValue(ctx, stageKey{}, f)
}

// EnterStage tells the StageFunc of ctx, if any, that the conversion reached stage. Converters
// call it, test fakes included.
func EnterStage(ctx context.Context, stage Stage) {
	if f, _ := ctx.Value(stageKey{}).(StageFunc); f != nil {
		f(stage)
	}
}

// progress is the part of one ffmpeg -progress block that shows work moving.
type progress struct {
	outTime   time.Duration
	totalSize int64
}

// runFFmpeg runs ffmpeg with its progress on stdout and stops it once that progress stops
// moving for too long. It returns only once the watch is done, so report is never called after.
func runFFmpeg(ctx context.Context, lim limits, w watch, args []string) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	r, pw := io.Pipe()
	defer r.Close()
	moved := make(chan progress)
	watched := make(chan struct{})
	go readProgress(ctx, r, moved)
	go func() {
		defer close(watched)
		w.enforce(ctx, cancel, lim, moved)
	}()

	args = append([]string{"-progress", "pipe:1", "-nostats"}, args...)
	bin := constants.FFmpegBinary
	if w.background {
		bin, args = background(args)
	}
	err := run(ctx, bin, args, pw)
	pw.Close()
	cancel(nil)
	<-watched
	return err
}

// readProgress sends each change in ffmpeg's progress output until ctx ends, then drains r so
// ffmpeg never blocks writing to it.
func readProgress(ctx context.Context, r io.Reader, moved chan<- progress) {
	defer io.Copy(io.Discard, r) //nolint:errcheck
	var last, cur progress
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		key, value, _ := strings.Cut(sc.Text(), "=")
		switch key {
		case "out_time_us":
			if us, err := strconv.ParseInt(value, 10, 64); err == nil {
				cur.outTime = time.Duration(us) * time.Microsecond
			}
		case "total_size":
			if n, err := strconv.ParseInt(value, 10, 64); err == nil {
				cur.totalSize = n
			}
		case "progress":
			if cur == last {
				continue
			}
			last = cur
			select {
			case moved <- cur:
			case <-ctx.Done():
				return
			}
		}
	}
}

// enforce cancels ctx with ErrStalled when no progress arrives in time. Before the end of the
// source the stall timeout applies; at the end, or when the duration is unknown, ffmpeg may be
// finishing the file in silence, so the deadline grows with the file's size.
func (w watch) enforce(ctx context.Context, cancel context.CancelCauseFunc, lim limits, moved <-chan progress) {
	wait := lim.stall
	if w.duration <= 0 {
		wait = w.endDeadline(lim)
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case p := <-moved:
			if w.report != nil {
				w.report(max(p.outTime, 0))
			}
			wait = lim.stall
			if w.duration <= 0 || float64(p.outTime) >= constants.FFmpegEndFraction*float64(w.duration) {
				wait = w.endDeadline(lim)
			}
			timer.Reset(wait)
		case <-timer.C:
			cancel(fmt.Errorf("ffmpeg %w for %s", ErrStalled, wait))
			return
		}
	}
}

func (w watch) endDeadline(lim limits) time.Duration {
	var size int64
	if info, err := os.Stat(w.sizeOf); err == nil {
		size = info.Size()
	}
	return lim.endBase + time.Duration(float64(lim.endPerGiB)*float64(size)/(1<<30))
}

// runProbe runs ffprobe with the cap lim.probe, since it prints no progress.
func runProbe(ctx context.Context, lim limits, args []string, stdout io.Writer) error {
	ctx, cancel := context.WithTimeoutCause(ctx, lim.probe, fmt.Errorf("ffprobe %w for %s", ErrStalled, lim.probe))
	defer cancel()
	return run(ctx, constants.FFprobeBinary, args, stdout)
}
