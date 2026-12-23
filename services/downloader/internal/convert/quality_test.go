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
	want := Quality{Width: 3840, Height: 1600, Codec: "hevc", Duration: 7200500 * time.Millisecond, DisplayWidth: 3840}
	if q != want {
		t.Errorf("quality = %+v, want %+v", q, want)
	}
}

func TestParseQualityReadsWhatTheCopyPlanNeeds(t *testing.T) {
	for aspect, want := range map[string]int{"32:27": 853, "1:1": 720, "0:1": 720, "N/A": 720, "": 720} {
		q, err := parseQuality([]byte(`{"format":{"duration":"10"},"streams":[{"codec_type":"video","codec_name":"hevc","width":720,"height":480,
			"sample_aspect_ratio":"` + aspect + `","color_transfer":"smpte2084"}]}`))
		if err != nil {
			t.Fatal(err)
		}
		if q.DisplayWidth != want || q.Width != 720 || q.Transfer != "smpte2084" {
			t.Errorf("aspect %q: quality = %+v, want %d square pixels wide in PQ", aspect, q, want)
		}
	}
}

func TestParseStreamsReadsTheDolbyVisionProfile(t *testing.T) {
	streams, err := ParseStreams([]byte(`{"streams":[
		{"codec_type":"video","codec_name":"hevc","side_data_list":[{"side_data_type":"Content light level metadata"},{"side_data_type":"DOVI configuration record","dv_profile":5}]},
		{"codec_type":"video","codec_name":"hevc"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if streams[0].DolbyVisionProfile != 5 || streams[1].DolbyVisionProfile != 0 {
		t.Errorf("profiles = %d, %d; want 5, 0", streams[0].DolbyVisionProfile, streams[1].DolbyVisionProfile)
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
	if info, err := os.Stat(file.VideoPath); err != nil || q.VideoBytes != info.Size() {
		t.Errorf("video size = %d, want the video piece's alone (%v)", q.VideoBytes, err)
	}
	if q.SizeBytes != want {
		t.Errorf("size = %d, want the video and default audio pieces' %d", q.SizeBytes, want)
	}
	if q.Width != 64 || q.Height != 48 || q.Codec != "h264" || (q.Duration-4*time.Second).Abs() > 100*time.Millisecond {
		t.Errorf("quality = %+v, want 64x48 H.264 for 4 seconds", q)
	}
}
