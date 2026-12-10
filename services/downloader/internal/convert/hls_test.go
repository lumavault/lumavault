package convert

import (
	"context"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
)

// sampleMP4 writes a converted-style MP4 with one H.264 video stream and an AAC audio stream
// per language.
func sampleMP4(t *testing.T, languages ...string) string {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "movie.mp4")
	args := []string{"-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10",
		"-f", "lavfi", "-i", "sine=duration=1", "-map", "0"}
	for range languages {
		args = append(args, "-map", "1")
	}
	args = append(args, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac")
	for i, lang := range languages {
		args = append(args, "-metadata:s:a:"+strconv.Itoa(i), "language="+lang)
	}
	args = append(args, "-disposition:a:0", "default", dst)
	if out, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	return dst
}

func TestHLSCopiesEachAudioTrackOfAMultiAudioFile(t *testing.T) {
	RequireTools(t)
	src := sampleMP4(t, "hin", "tam")
	got, err := New(1).HLS(context.Background(), src, filepath.Join(t.TempDir(), "hls"))
	if err != nil {
		t.Fatal(err)
	}
	video, err := Probe(context.Background(), got.VideoPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(video) != 1 || video[0].Type != "video" {
		t.Errorf("video copy streams = %+v, want one video stream", video)
	}
	var langs []string
	for _, track := range got.Tracks {
		langs = append(langs, track.Language)
		audio, err := Probe(context.Background(), track.Path)
		if err != nil {
			t.Fatal(err)
		}
		if len(audio) != 1 || audio[0].Type != "audio" || audio[0].Codec != "aac" {
			t.Errorf("audio copy of stream %d = %+v, want one AAC stream", track.StreamIndex, audio)
		}
	}
	if want := []string{"hi", "ta"}; !slices.Equal(langs, want) {
		t.Errorf("languages = %v, want %v", langs, want)
	}
	if !got.Tracks[0].Default || got.Tracks[1].Default {
		t.Errorf("tracks = %+v, want only the first default", got.Tracks)
	}
}

func TestHLSOfASingleAudioFileListsTheTrackOnly(t *testing.T) {
	RequireTools(t)
	src := sampleMP4(t, "eng")
	got, err := New(1).HLS(context.Background(), src, filepath.Join(t.TempDir(), "hls"))
	if err != nil {
		t.Fatal(err)
	}
	if got.VideoPath != "" || len(got.Tracks) != 1 || got.Tracks[0].Path != "" {
		t.Errorf("hls = %+v, want one track and no copies", got)
	}
	if got.Tracks[0].Language != "en" || got.Tracks[0].Codec != "aac" || got.Tracks[0].Channels != 1 {
		t.Errorf("track = %+v, want en aac mono", got.Tracks[0])
	}
}

func TestVideoCopyArgsReencodesWhatBrowsersCannotPlay(t *testing.T) {
	streams := []Stream{{Index: 0, Type: "video", Codec: "mpeg4"}, {Index: 1, Type: "audio", Codec: "aac"}}
	args, err := VideoCopyArgs("in", "out", streams)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(args, "libx264") || !slices.Contains(args, "-an") {
		t.Errorf("args = %v, want H.264 with no audio", args)
	}
}
