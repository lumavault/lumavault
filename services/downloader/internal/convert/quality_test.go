package convert

import (
	"context"
	"errors"
	"os"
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
	want := Quality{Width: 3840, Height: 1600, Codec: "hevc", Duration: 7200500 * time.Millisecond}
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

func TestQualityMeasuresTheVideoAndMainAudioPieces(t *testing.T) {
	RequireTools(t)
	src := sampleSource(t, 4, []string{"-c:v", "libx264", "-pix_fmt", "yuv420p"}, "ac3", "eng", "fra")
	c := New(1)
	file := convertSample(t, c, src, "fr")
	q, err := c.Quality(context.Background(), file)
	if err != nil {
		t.Fatal(err)
	}
	var want int64
	for _, path := range []string{file.VideoPath, file.Tracks[0].Path} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		want += info.Size()
	}
	if q.SizeBytes != want {
		t.Errorf("size = %d, want the video and default audio pieces' %d", q.SizeBytes, want)
	}
	if q.Width != 64 || q.Height != 48 || q.Codec != "h264" || (q.Duration-4*time.Second).Abs() > 100*time.Millisecond {
		t.Errorf("quality = %+v, want 64x48 H.264 for 4 seconds", q)
	}
}
