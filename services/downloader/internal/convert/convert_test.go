package convert

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestQueueCountsWaitingConversions(t *testing.T) {
	c := New(1)
	if err := c.acquire(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error)
	go func() {
		_, err := c.Convert(ctx, "in.mkv", "out.mp4", "hls", "")
		done <- err
	}()
	deadline := time.Now().Add(5 * time.Second)
	for c.Queue().Waiting == 0 {
		if time.Now().After(deadline) {
			t.Fatal("conversion never showed as waiting")
		}
		time.Sleep(time.Millisecond)
	}
	time.Sleep(20 * time.Millisecond)
	q := c.Queue()
	if q.Running != 1 || q.Waiting != 1 || q.OldestWait < 20*time.Millisecond {
		t.Errorf("Queue() = %+v, want 1 running, 1 waiting for at least 20ms", q)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("Convert() = %v, want context.Canceled", err)
	}
	if q := c.Queue(); q.Waiting != 0 || q.OldestWait != 0 {
		t.Errorf("Queue() after the wait ended = %+v, want none waiting", q)
	}
}

func TestRunMarksAFullDisk(t *testing.T) {
	full := "echo '[mp4 @ 0x1] Error writing trailer: No space left on device' >&2; exit 1"
	err := run(context.Background(), "sh", []string{"-c", full}, nil)
	if !errors.Is(err, syscall.ENOSPC) || !strings.Contains(err.Error(), "Error writing trailer") {
		t.Errorf("run = %v, want a disk-full error that keeps the output", err)
	}
	err = run(context.Background(), "sh", []string{"-c", "echo 'Invalid data found' >&2; exit 1"}, nil)
	if err == nil || errors.Is(err, syscall.ENOSPC) {
		t.Errorf("run = %v, want a failure that is not disk-full", err)
	}
}

func TestArgsCopiesWhatBrowsersPlay(t *testing.T) {
	args, err := Args("in.mkv", "out.mp4", []Stream{
		{Index: 0, Type: "video", Codec: "mjpeg", AttachedPicture: true},
		{Index: 1, Type: "video", Codec: "hevc", PixelFormat: "yuv420p10le"},
		{Index: 2, Type: "audio", Codec: "aac", Channels: 2},
		{Index: 3, Type: "subtitle", Codec: "subrip"},
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	got := strings.Join(args, " ")
	want := "-nostdin -v error -y -i in.mkv -map 0:1 -map 0:2 -map_chapters 0 -sn -dn -c:v copy -tag:v hvc1 -c:a:0 copy -disposition:a:0 default -movflags +faststart -f mp4 out.mp4"
	if got != want {
		t.Errorf("args =\n%s\nwant\n%s", got, want)
	}
}

func TestArgsReencodesTheRest(t *testing.T) {
	args, err := Args("in.mkv", "out.mp4", []Stream{
		{Index: 0, Type: "video", Codec: "h264", PixelFormat: "yuv420p10le"},
		{Index: 1, Type: "audio", Codec: "dts", Channels: 8},
		{Index: 2, Type: "audio", Codec: "ac3"},
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	got := strings.Join(args, " ")
	for _, want := range []string{
		"-c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p",
		"-c:a:0 aac -ac:a:0 6 -b:a:0 384k",
		"-c:a:1 aac -ac:a:1 2 -b:a:1 192k",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("args missing %q:\n%s", want, got)
		}
	}
}

func TestArgsPutsOriginalLanguageAudioFirst(t *testing.T) {
	streams := []Stream{
		{Index: 0, Type: "video", Codec: "h264", PixelFormat: "yuv420p"},
		{Index: 1, Type: "audio", Codec: "aac", Language: "tam", Default: true},
		{Index: 2, Type: "audio", Codec: "aac", Language: "tel"},
		{Index: 3, Type: "audio", Codec: "aac", Language: "hin"},
	}
	for _, tc := range []struct {
		name, language, maps string
	}{
		{"matched", "hi", "-map 0:0 -map 0:3 -map 0:1 -map 0:2"},
		{"unmatched", "en", "-map 0:0 -map 0:1 -map 0:2 -map 0:3"},
		{"unknown", "", "-map 0:0 -map 0:1 -map 0:2 -map 0:3"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			args, err := Args("in.mkv", "out.mp4", slices.Clone(streams), tc.language)
			if err != nil {
				t.Fatal(err)
			}
			got := strings.Join(args, " ")
			if !strings.Contains(got, tc.maps+" -map_chapters") {
				t.Errorf("args =\n%s\nwant maps %q", got, tc.maps)
			}
			if !strings.Contains(got, "-disposition:a:0 default -disposition:a:1 0 -disposition:a:2 0") {
				t.Errorf("only the first audio track should be default:\n%s", got)
			}
		})
	}
}

func TestSameLanguage(t *testing.T) {
	for _, tc := range []struct {
		tag, want string
		same      bool
	}{
		{"hin", "hi", true},
		{"hi-IN", "hi", true},
		{"fre", "fr", true},
		{"tam", "hi", false},
		{"", "hi", false},
		{"und", "", false},
	} {
		if got := SameLanguage(tc.tag, tc.want); got != tc.same {
			t.Errorf("SameLanguage(%q, %q) = %v, want %v", tc.tag, tc.want, got, tc.same)
		}
	}
}

func TestArgsNeedsVideo(t *testing.T) {
	_, err := Args("in", "out", []Stream{{Index: 0, Type: "audio", Codec: "aac"}}, "")
	if !errors.Is(err, ErrNoVideo) {
		t.Errorf("err = %v", err)
	}
}

// RequireTools skips a test when ffmpeg or ffprobe is not installed.
func RequireTools(t *testing.T) {
	t.Helper()
	if err := CheckTools(); err != nil {
		t.Skipf("skipping: %v (install ffmpeg to run conversion tests)", err)
	}
}

func TestConvertMakesStandardMP4(t *testing.T) {
	RequireTools(t)
	dir := t.TempDir()
	src := filepath.Join(dir, "in.mkv")
	gen := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10",
		"-f", "lavfi", "-i", "sine=duration=1", "-c:v", "mpeg4", "-c:a", "ac3", src)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	dst := filepath.Join(dir, "out.mp4")
	if _, err := New(1).Convert(context.Background(), src, dst, filepath.Join(dir, "hls"), ""); err != nil {
		t.Fatal(err)
	}
	streams, err := Probe(context.Background(), dst)
	if err != nil {
		t.Fatal(err)
	}
	codecs := []string{}
	for _, s := range streams {
		codecs = append(codecs, s.Codec)
	}
	if !slices.Equal(codecs, []string{"h264", "aac"}) {
		t.Errorf("codecs = %v, want h264 and aac", codecs)
	}
}

func TestConvertMakesOriginalLanguageTheDefaultAudio(t *testing.T) {
	RequireTools(t)
	dir := t.TempDir()
	src := filepath.Join(dir, "in.mkv")
	gen := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10",
		"-f", "lavfi", "-i", "sine=duration=1", "-map", "0", "-map", "1", "-map", "1", "-map", "1",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
		"-metadata:s:a:0", "language=tam", "-metadata:s:a:1", "language=tel", "-metadata:s:a:2", "language=hin",
		"-disposition:a:0", "default", src)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	dst := filepath.Join(dir, "out.mp4")
	if _, err := New(1).Convert(context.Background(), src, dst, filepath.Join(dir, "hls"), "hi"); err != nil {
		t.Fatal(err)
	}
	streams, err := Probe(context.Background(), dst)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, s := range streams {
		if s.Type == "audio" {
			got = append(got, fmt.Sprintf("%s:%v", s.Language, s.Default))
		}
	}
	if want := []string{"hin:true", "tam:false", "tel:false"}; !slices.Equal(got, want) {
		t.Errorf("audio = %v, want %v", got, want)
	}
}
