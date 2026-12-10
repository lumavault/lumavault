package convert

import (
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestParseQualitySkipsCoverArt(t *testing.T) {
	q, err := parseQuality([]byte(`{"format":{"duration":"7200.5"},"streams":[
		{"codec_type":"video","codec_name":"mjpeg","width":600,"height":900,"disposition":{"attached_pic":1}},
		{"codec_type":"video","codec_name":"HEVC","width":3840,"height":1600,"disposition":{}},
		{"codec_type":"audio","codec_name":"aac"},
		{"codec_type":"audio","codec_name":"ac3"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	want := Quality{Width: 3840, Height: 1600, Codec: "hevc", Duration: 7200500 * time.Millisecond, AudioTracks: 2}
	if q != want {
		t.Errorf("quality = %+v, want %+v", q, want)
	}
}

func TestParseQualityNeedsVideoAndDuration(t *testing.T) {
	if _, err := parseQuality([]byte(`{"format":{"duration":"10"},"streams":[{"codec_type":"audio"}]}`)); !errors.Is(err, ErrNoVideo) {
		t.Errorf("no video: err = %v", err)
	}
	if _, err := parseQuality([]byte(`{"format":{},"streams":[{"codec_type":"video","codec_name":"h264"}]}`)); !errors.Is(err, ErrNoDuration) {
		t.Errorf("no duration: err = %v", err)
	}
}

func TestQualityProbesAConvertedFile(t *testing.T) {
	RequireTools(t)
	dst := filepath.Join(t.TempDir(), "out.mp4")
	gen := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=128x96:rate=10",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", dst)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	q, err := New(1).Quality(context.Background(), dst)
	if err != nil {
		t.Fatal(err)
	}
	if q.Width != 128 || q.Height != 96 || q.Codec != "h264" || q.Duration < 1900*time.Millisecond || q.SizeBytes == 0 {
		t.Errorf("quality = %+v", q)
	}
}
