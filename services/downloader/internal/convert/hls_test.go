package convert

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// sampleSource writes a source with a seconds-long test video encoded by videoArgs and one
// audio stream per language, encoded by audioCodec.
func sampleSource(t *testing.T, seconds int, videoArgs []string, audioCodec string, languages ...string) string {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "movie.mkv")
	d := strconv.Itoa(seconds)
	args := []string{"-v", "error", "-f", "lavfi", "-i", "testsrc=duration=" + d + ":size=64x48:rate=10",
		"-f", "lavfi", "-i", "sine=duration=" + d, "-map", "0"}
	for range languages {
		args = append(args, "-map", "1")
	}
	args = append(append(args, videoArgs...), "-c:a", audioCodec)
	for i, lang := range languages {
		args = append(args, "-metadata:s:a:"+strconv.Itoa(i), "language="+lang)
	}
	args = append(args, dst)
	if out, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	return dst
}

// mpeg4Video is video no browser plays, so conversion re-encodes it. Its keyframes come every
// 12 frames, which is not 2 seconds.
var mpeg4Video = []string{"-c:v", "mpeg4"}

// fragments counts the moof boxes of a fragmented MP4.
func fragments(t *testing.T, path string) int {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return bytes.Count(b, []byte("moof"))
}

func convertSample(t *testing.T, c *Converter, src, language string) HLS {
	t.Helper()
	dir := t.TempDir()
	got, err := c.Convert(context.Background(), src, filepath.Join(dir, "movie.mp4"), filepath.Join(dir, "hls"), language)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestConvertWritesHLSForASingleAudioFile(t *testing.T) {
	RequireTools(t)
	src := sampleSource(t, 6, mpeg4Video, "libmp3lame", "eng")
	got := convertSample(t, New(1), src, "")

	video, err := Probe(context.Background(), got.VideoPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(video) != 1 || video[0].Type != "video" || video[0].Codec != "h264" {
		t.Errorf("video piece streams = %+v, want one H.264 stream", video)
	}
	// Encoded video has a keyframe every 2 seconds, so 6 seconds make 3 fragments.
	if n := fragments(t, got.VideoPath); n != 3 {
		t.Errorf("video piece has %d fragments, want 3", n)
	}
	if len(got.Tracks) != 1 {
		t.Fatalf("tracks = %+v, want one", got.Tracks)
	}
	track := got.Tracks[0]
	if track.StreamIndex != 1 || track.Language != "en" || track.Codec != "aac" || track.Channels != 1 || !track.Default {
		t.Errorf("track = %+v, want stream 1, en, AAC mono, default", track)
	}
	// MP3 becomes AAC in the HLS piece.
	audio, err := Probe(context.Background(), track.Path)
	if err != nil {
		t.Fatal(err)
	}
	if len(audio) != 1 || audio[0].Codec != "aac" {
		t.Errorf("audio piece streams = %+v, want one AAC stream", audio)
	}
}

func TestConvertTakesHLSAudioFromTheSourceInTheMP4Order(t *testing.T) {
	RequireTools(t)
	src := sampleSource(t, 1, []string{"-c:v", "libx264", "-pix_fmt", "yuv420p"}, "ac3", "hin", "tam")
	got := convertSample(t, New(1), src, "ta")
	var langs []string
	for i, track := range got.Tracks {
		langs = append(langs, track.Language)
		if track.StreamIndex != i+1 || track.Default != (i == 0) || track.Codec != "aac" {
			t.Errorf("track %d = %+v, want stream %d, AAC, default only first", i, track, i+1)
		}
	}
	if want := []string{"ta", "hi"}; !slices.Equal(langs, want) {
		t.Errorf("languages = %v, want %v", langs, want)
	}
}

func TestConvertSplitsCopiedVideoIntoFragmentsOfAtLeastTwoSeconds(t *testing.T) {
	RequireTools(t)
	// A keyframe every half second.
	src := sampleSource(t, 6, []string{"-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "5"}, "aac", "eng")
	got := convertSample(t, New(1), src, "")
	if n := fragments(t, got.VideoPath); n != 3 {
		t.Errorf("video piece has %d fragments, want 3", n)
	}
}

// recordFFmpeg puts an ffmpeg first on PATH that runs the real one and records each run's
// arguments, and whether it started while another run was still going.
func recordFFmpeg(t *testing.T) (runs func() []string, overlapped func() bool) {
	t.Helper()
	real, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg not installed")
	}
	dir := t.TempDir()
	log, lock, overlaps := filepath.Join(dir, "runs"), filepath.Join(dir, "lock"), filepath.Join(dir, "overlaps")
	script := "#!/bin/sh\n" +
		"mkdir '" + lock + "' 2>/dev/null || echo overlap >> '" + overlaps + "'\n" +
		"echo \"$*\" >> '" + log + "'\n" +
		"'" + real + "' \"$@\"\ncode=$?\n" +
		"rmdir '" + lock + "' 2>/dev/null\nexit $code\n"
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	runs = func() []string {
		b, _ := os.ReadFile(log)
		return strings.Split(strings.TrimSpace(string(b)), "\n")
	}
	overlapped = func() bool {
		_, err := os.Stat(overlaps)
		return err == nil
	}
	return runs, overlapped
}

func TestConversionsRunTheEncoderOnceAndNeverAtOnce(t *testing.T) {
	RequireTools(t)
	a := sampleSource(t, 2, mpeg4Video, "ac3", "eng")
	b := sampleSource(t, 2, mpeg4Video, "ac3", "eng", "fra")
	runs, overlapped := recordFFmpeg(t)

	c := New(1)
	var wg sync.WaitGroup
	for _, src := range []string{a, b} {
		dir := t.TempDir()
		wg.Go(func() {
			if _, err := c.Convert(context.Background(), src, filepath.Join(dir, "movie.mp4"), filepath.Join(dir, "hls"), ""); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()

	if overlapped() {
		t.Error("two ffmpeg runs overlapped with one conversion slot")
	}
	all := runs()
	// Each conversion writes its MP4, its video piece, and one piece per audio track.
	if len(all) != 2*2+1+2 {
		t.Errorf("ffmpeg ran %d times, want 7: %v", len(all), all)
	}
	encodes := 0
	for _, args := range all {
		encodes += strings.Count(args, "libx264")
	}
	if encodes != 2 {
		t.Errorf("the video encoder ran %d times for two conversions, want 2", encodes)
	}
}

func TestVideoCopyArgsNeverReencode(t *testing.T) {
	args := VideoCopyArgs("in.mp4", "out.mp4", "hevc")
	if slices.Contains(args, "libx264") || !slices.Contains(args, "copy") || !slices.Contains(args, "-an") {
		t.Errorf("args = %v, want a video-only copy", args)
	}
	if i := slices.Index(args, "-tag:v"); i < 0 || args[i+1] != "hvc1" {
		t.Errorf("args = %v, want HEVC tagged hvc1", args)
	}
	if i := slices.Index(args, "-min_frag_duration"); i < 0 || args[i+1] != "2000000" {
		t.Errorf("args = %v, want fragments of at least 2 seconds", args)
	}
}

func TestAudioCopyArgsCopyOnlyAAC(t *testing.T) {
	aac := AudioCopyArgs("in.mkv", Stream{Index: 2, Type: "audio", Codec: "aac", Channels: 2}, "out.mp4")
	if i := slices.Index(aac, "-c:a"); i < 0 || aac[i+1] != "copy" {
		t.Errorf("AAC args = %v, want a copy", aac)
	}
	mp3 := AudioCopyArgs("in.mkv", Stream{Index: 3, Type: "audio", Codec: "mp3", Channels: 2}, "out.mp4")
	if i := slices.Index(mp3, "-c:a"); i < 0 || mp3[i+1] != "aac" || !slices.Contains(mp3, "192k") {
		t.Errorf("MP3 args = %v, want stereo AAC", mp3)
	}
	dts := AudioCopyArgs("in.mkv", Stream{Index: 1, Type: "audio", Codec: "dts", Channels: 8}, "out.mp4")
	if i := slices.Index(dts, "-ac"); i < 0 || dts[i+1] != "6" || !slices.Contains(dts, "384k") {
		t.Errorf("7.1 DTS args = %v, want 5.1 AAC", dts)
	}
	if i := slices.Index(dts, "-map"); i < 0 || dts[i+1] != "0:1" {
		t.Errorf("args = %v, want the source stream mapped", dts)
	}
}
