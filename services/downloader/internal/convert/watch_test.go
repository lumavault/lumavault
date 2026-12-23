package convert

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"
)

// fakeTools puts fake ffprobe and ffmpeg scripts first on PATH. ffprobe reports one video
// and one audio stream ten seconds long.
func fakeTools(t *testing.T, ffprobe, ffmpeg string) {
	t.Helper()
	dir := t.TempDir()
	if ffprobe == "" {
		ffprobe = `echo '{"format":{"duration":"10.0"},"streams":[{"index":0,"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"},{"index":1,"codec_type":"audio","codec_name":"aac"}]}'`
	}
	for name, body := range map[string]string{"ffprobe": ffprobe, "ffmpeg": ffmpeg} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func fastConverter() *Converter {
	c := New(1)
	c.limits = limits{stall: 300 * time.Millisecond, endBase: time.Second, endPerGiB: time.Second, probe: 300 * time.Millisecond}
	return c
}

func convertFake(t *testing.T, c *Converter) (time.Duration, error) {
	t.Helper()
	dir := t.TempDir()
	start := time.Now()
	_, err := c.Convert(context.Background(), filepath.Join(dir, "in.mkv"), filepath.Join(dir, "hls"), "")
	return time.Since(start), err
}

func TestConvertStopsASilentFFmpeg(t *testing.T) {
	fakeTools(t, "", "exec sleep 30")
	c := fastConverter()
	took, err := convertFake(t, c)
	if !errors.Is(err, ErrStalled) {
		t.Fatalf("err = %v, want ErrStalled", err)
	}
	if took > 5*time.Second {
		t.Errorf("took %s to stop a stalled ffmpeg", took)
	}
	// The slot is free again for the next job.
	if q := c.Queue(); q.Running != 0 {
		t.Errorf("Queue() = %+v, want the conversion slot free", q)
	}
}

func TestConvertStopsFFmpegWhoseProgressStopsMidway(t *testing.T) {
	fakeTools(t, "", `printf 'out_time_us=1000000\ntotal_size=10\nprogress=continue\n'; exec sleep 30`)
	if _, err := convertFake(t, fastConverter()); !errors.Is(err, ErrStalled) {
		t.Fatalf("err = %v, want ErrStalled", err)
	}
}

func TestConvertLetsSlowProgressFinish(t *testing.T) {
	fakeTools(t, "", `for i in 1 2 3 4 5 6; do printf 'out_time_us=%s000000\nprogress=continue\n' $i; sleep 0.15; done`)
	if _, err := convertFake(t, fastConverter()); err != nil {
		t.Fatalf("err = %v, want a finished conversion", err)
	}
}

func TestConvertGivesAQuietEndTheEndDeadline(t *testing.T) {
	// At the end of the ten second source ffmpeg goes quiet for longer than the stall timeout
	// but within the end deadline.
	fakeTools(t, "", `printf 'out_time_us=10000000\nprogress=continue\n'; sleep 0.6`)
	if _, err := convertFake(t, fastConverter()); err != nil {
		t.Fatalf("err = %v, want a finished conversion", err)
	}
}

// progressCalls records what a ProgressFunc hears.
type progressCalls struct {
	mu    sync.Mutex
	calls [][2]time.Duration
}

func (p *progressCalls) hear(done, length time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls = append(p.calls, [2]time.Duration{done, length})
}

func convertWithProgress(t *testing.T) [][2]time.Duration {
	t.Helper()
	var p progressCalls
	dir := t.TempDir()
	ctx := WithProgress(context.Background(), p.hear)
	if _, err := fastConverter().Convert(ctx, filepath.Join(dir, "in.mkv"), filepath.Join(dir, "hls"), ""); err != nil {
		t.Fatalf("err = %v, want a finished conversion", err)
	}
	return p.calls
}

func TestConvertReportsTheVideoAndThenTheAudioProgress(t *testing.T) {
	// Every ffmpeg run prints the same progress: the video piece, then the one audio piece. Each
	// run lingers well inside the end deadline, so its last line is heard before it exits.
	fakeTools(t, "", `for i in 2 5 10; do printf 'out_time_us=%s000000\nprogress=continue\n' $i; done; sleep 0.3`)
	step := [][2]time.Duration{
		{2 * time.Second, 10 * time.Second},
		{5 * time.Second, 10 * time.Second},
		{10 * time.Second, 10 * time.Second},
		{0, 0},
	}
	if got, want := convertWithProgress(t), slices.Concat(step, step); !slices.Equal(got, want) {
		t.Errorf("progress = %v, want %v", got, want)
	}
}

func TestConvertReportsNoProgressForASourceOfUnknownLength(t *testing.T) {
	fakeTools(t, `echo '{"format":{},"streams":[{"index":0,"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"},{"index":1,"codec_type":"audio","codec_name":"aac"}]}'`,
		`printf 'out_time_us=2000000\nprogress=continue\n'`)
	if got := convertWithProgress(t); len(got) != 0 {
		t.Errorf("progress = %v, want none", got)
	}
}

func TestProbeStopsAHungFFprobe(t *testing.T) {
	fakeTools(t, "exec sleep 30", "true")
	if _, err := convertFake(t, fastConverter()); !errors.Is(err, ErrStalled) {
		t.Fatalf("err = %v, want ErrStalled", err)
	}
}

func TestQualityGivesTheProbeMoreThanTheFlatCap(t *testing.T) {
	video := filepath.Join(t.TempDir(), "video.mp4")
	if err := os.WriteFile(video, []byte("video"), 0o600); err != nil {
		t.Fatal(err)
	}
	const found = `echo '{"format":{"duration":"10.0"},"streams":[{"codec_type":"video","codec_name":"h264","width":64,"height":48}]}'`
	// Longer than the flat probe cap of 300 ms, but within the end deadline of 1 s.
	fakeTools(t, "sleep 0.5; "+found, "true")
	if _, err := fastConverter().Quality(context.Background(), HLS{VideoPath: video}); err != nil {
		t.Errorf("slow probe: err = %v, want it to finish", err)
	}
	fakeTools(t, "exec sleep 30", "true")
	if _, err := fastConverter().Quality(context.Background(), HLS{VideoPath: video}); !errors.Is(err, ErrStalled) {
		t.Errorf("hung probe: err = %v, want ErrStalled", err)
	}
}

func TestEndDeadlineGrowsWithFileSize(t *testing.T) {
	path := filepath.Join(t.TempDir(), "out.mp4")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, 3<<30); err != nil {
		t.Fatal(err)
	}
	lim := limits{endBase: 2 * time.Minute, endPerGiB: time.Minute}
	if got := (watch{sizeOf: path}).endDeadline(lim); got != 5*time.Minute {
		t.Errorf("end deadline = %s, want 5m", got)
	}
	if got := (watch{sizeOf: filepath.Join(t.TempDir(), "missing")}).endDeadline(lim); got != 2*time.Minute {
		t.Errorf("end deadline of a missing file = %s, want 2m", got)
	}
}

func TestConvertReportsEachStepsProgressAfterItsStage(t *testing.T) {
	// An AC-3 track is two ffmpeg runs, its copy and its AAC fallback. Every fake run stops
	// halfway into the ten second source.
	probe := `echo '{"format":{"duration":"10.0"},"streams":[{"index":0,"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"},{"index":1,"codec_type":"audio","codec_name":"ac3","channels":6}]}'`
	fakeTools(t, probe, `printf 'out_time_us=5000000\nprogress=continue\n'; sleep 0.1`)
	var mu sync.Mutex
	var heard []string
	note := func(s string) {
		mu.Lock()
		defer mu.Unlock()
		heard = append(heard, s)
	}
	ctx := WithProgress(context.Background(), func(done, length time.Duration) { note(fmt.Sprintf("%s of %s", done, length)) })
	ctx = WithStages(ctx, func(s Stage) { note(map[Stage]string{StageEncoding: "video", StageAudio: "audio"}[s]) })
	dir := t.TempDir()
	if _, err := fastConverter().Convert(ctx, filepath.Join(dir, "in.mkv"), filepath.Join(dir, "hls"), ""); err != nil {
		t.Fatalf("err = %v, want a finished conversion", err)
	}
	// The audio step counts both runs as one piece of work, and each step ends with two zeros.
	want := []string{"video", "5s of 10s", "0s of 0s", "audio", "5s of 20s", "15s of 20s", "0s of 0s"}
	if !slices.Equal(heard, want) {
		t.Errorf("heard %v, want %v", heard, want)
	}
}
