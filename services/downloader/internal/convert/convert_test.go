package convert

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestQueueCountsWaitingConversions(t *testing.T) {
	fakeTools(t, "", "true")
	c := New(1)
	for _, l := range lanes(c) {
		if err := l.acquire(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error)
	go func() {
		_, err := c.Convert(ctx, "in.mkv", "hls", "")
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
	if q.Running != 2 || q.Waiting != 1 || q.OldestWait < 20*time.Millisecond {
		t.Errorf("Queue() = %+v, want 2 running, 1 waiting for at least 20ms", q)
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

func TestConvertNeedsVideo(t *testing.T) {
	RequireTools(t)
	src := filepath.Join(t.TempDir(), "in.mka")
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1", src).CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	if _, err := New(1).Convert(context.Background(), src, filepath.Join(t.TempDir(), "hls"), ""); !errors.Is(err, ErrNoVideo) {
		t.Errorf("err = %v, want ErrNoVideo", err)
	}
}

func TestConvertRefusesASilentFileBeforeRunningFFmpeg(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "ran")
	fakeTools(t, `echo '{"format":{"duration":"10.0"},"streams":[{"index":0,"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"}]}'`,
		"touch '"+marker+"'")
	if _, err := convertFake(t, fastConverter()); !errors.Is(err, ErrNoAudio) {
		t.Errorf("err = %v, want ErrNoAudio", err)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("stat marker = %v, want ffmpeg never run", err)
	}
}

func TestAudioOrderPutsTheChosenLanguageFirst(t *testing.T) {
	streams := []Stream{
		{Index: 0, Type: "video", Codec: "h264"},
		{Index: 1, Type: "audio", Language: "tam", Default: true},
		{Index: 2, Type: "audio", Language: "tel"},
		{Index: 3, Type: "audio", Language: "hin"},
	}
	for language, want := range map[string][]int{"hi": {3, 1, 2}, "en": {1, 2, 3}, "": {1, 2, 3}} {
		var got []int
		for _, a := range audioOrder(streams, language) {
			got = append(got, a.Index)
		}
		if !slices.Equal(got, want) {
			t.Errorf("order for %q = %v, want %v", language, got, want)
		}
	}
}

// RequireTools skips a test when ffmpeg or ffprobe is not installed.
func RequireTools(t *testing.T) {
	t.Helper()
	if err := CheckTools(); err != nil {
		t.Skipf("skipping: %v (install ffmpeg to run conversion tests)", err)
	}
}
