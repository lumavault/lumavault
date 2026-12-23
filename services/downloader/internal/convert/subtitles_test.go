package convert

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestCleanLanguage(t *testing.T) {
	for raw, want := range map[string]string{
		"eng": "en", "fre": "fr", "pt_BR": "pt-BR", "zh-hant-tw": "zh-Hant-TW", "en-US-x-abc": "en-US",
		"": "", "und": "", "xx": "", "qaa": "", "not a tag": "",
	} {
		if got := CleanLanguage(raw); got != want {
			t.Errorf("CleanLanguage(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestSidecarReadsItsName(t *testing.T) {
	cases := []struct {
		path, video string
		want        Subtitle
	}{
		{"Movie.2020.en.forced.srt", "Movie.2020.mkv", Subtitle{Language: "en", Forced: true}},
		{"Movie.2020.eng.SDH.srt", "Movie.2020.mkv", Subtitle{Language: "en", Label: "SDH"}},
		{"Subs/2_English.srt", "Movie.mkv", Subtitle{Label: "English"}},
		{"Movie.pt-br.ass", "Movie.mkv", Subtitle{Language: "pt-BR"}},
	}
	for _, c := range cases {
		if got := sidecar(c.path, c.video); got != c.want {
			t.Errorf("sidecar(%q) = %+v, want %+v", c.path, got, c.want)
		}
	}
}

func TestSubtitleTitleNamesFlaggedTracks(t *testing.T) {
	if got := subtitleTitle("", map[string]int{"hearing_impaired": 1}); got != "CC" {
		t.Errorf("got %q", got)
	}
	if got := subtitleTitle("English SDH", map[string]int{"hearing_impaired": 1}); got != "English SDH" {
		t.Errorf("got %q", got)
	}
	if got := subtitleTitle("Director", map[string]int{"comment": 1}); got != "Director (Commentary)" {
		t.Errorf("got %q", got)
	}
}

func TestPictureSubtitlesAreNotText(t *testing.T) {
	for _, codec := range []string{"hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle"} {
		if IsTextSubtitle(Stream{Type: "subtitle", Codec: codec}) {
			t.Errorf("%s counted as text", codec)
		}
	}
	for _, codec := range []string{"dvd_subtitle", "hdmv_pgs_subtitle"} {
		if !IsOCRSubtitle(Stream{Type: "subtitle", Codec: codec}) {
			t.Errorf("%s not read with OCR", codec)
		}
	}
	if IsOCRSubtitle(Stream{Type: "subtitle", Codec: "subrip"}) {
		t.Error("subrip sent to OCR")
	}
	if !IsTextSubtitle(Stream{Type: "subtitle", Codec: "subrip"}) {
		t.Error("subrip not counted as text")
	}
}

const srt = "1\n00:00:00,000 --> 00:00:00,900\nHello\n"

const ass = `[Script Info]
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:00.90,Default,,0,0,0,,Bonjour
`

func TestSubtitlesWritesEmbeddedAndLooseTracks(t *testing.T) {
	RequireTools(t)
	dir := t.TempDir()
	write := func(name, body string) string {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	srtPath, assPath := write("in.srt", srt), write("in.ass", ass)
	src := filepath.Join(dir, "source", "Movie.mkv")
	if err := os.MkdirAll(filepath.Dir(src), 0o700); err != nil {
		t.Fatal(err)
	}
	gen := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10",
		"-i", srtPath, "-i", assPath, "-map", "0", "-map", "1", "-map", "2", "-c:v", "mpeg4", "-c:s:0", "srt", "-c:s:1", "ass",
		"-metadata:s:s:0", "language=eng", "-disposition:s:0", "default",
		"-metadata:s:s:1", "language=fre", "-metadata:s:s:1", "title=Signs", src)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	write("source/sidecars/0/Movie.de.forced.srt", srt)

	subs, err := New(1).Subtitles(context.Background(), src, filepath.Join(dir, "subtitles"))
	if err != nil {
		t.Fatal(err)
	}
	want := []Subtitle{
		{Language: "en", Default: true},
		{Language: "fr", Label: "Signs"},
		{Language: "de", Forced: true},
	}
	if len(subs) != len(want) {
		t.Fatalf("got %d subtitles, want %d: %+v", len(subs), len(want), subs)
	}
	for i, sub := range subs {
		body, err := os.ReadFile(sub.Path)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(string(body), "WEBVTT") {
			t.Errorf("track %d is not WebVTT: %q", i, body)
		}
		sub.Path = ""
		if sub != want[i] {
			t.Errorf("track %d = %+v, want %+v", i, sub, want[i])
		}
	}
}

func TestSubtitlesReportsTheProgressOfItsTextPass(t *testing.T) {
	// The fake ffmpeg lingers after its progress line, so the line is heard before it exits.
	probe := `echo '{"format":{"duration":"10.0"},"streams":[{"index":0,"codec_type":"video","codec_name":"h264"},{"index":1,"codec_type":"subtitle","codec_name":"subrip"}]}'`
	// A long cue ends late, so the cue after it reports an earlier time.
	fakeTools(t, probe, `printf 'out_time_us=5000000\nprogress=continue\nout_time_us=2000000\nprogress=continue\n'; sleep 0.1`)
	// Reports arrive one at a time, before Subtitles returns.
	var got [][2]time.Duration
	ctx := WithProgress(context.Background(), func(done, length time.Duration) { got = append(got, [2]time.Duration{done, length}) })
	dir := t.TempDir()
	if _, err := fastConverter().Subtitles(ctx, filepath.Join(dir, "in.mkv"), filepath.Join(dir, "subtitles")); err != nil {
		t.Fatal(err)
	}
	// The earlier time does not pull the progress back.
	if want := [][2]time.Duration{{5 * time.Second, 10 * time.Second}, {5 * time.Second, 10 * time.Second}, {0, 0}}; !slices.Equal(got, want) {
		t.Errorf("progress = %v, want %v", got, want)
	}
}

func TestSubtitlesOfAFileWithNoneIsEmpty(t *testing.T) {
	RequireTools(t)
	dir := t.TempDir()
	src := filepath.Join(dir, "in.mkv")
	gen := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10", "-c:v", "mpeg4", src)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	subs, err := New(1).Subtitles(context.Background(), src, filepath.Join(dir, "subtitles"))
	if err != nil || len(subs) != 0 {
		t.Errorf("subs = %v, err = %v, want none", subs, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "subtitles")); !os.IsNotExist(err) {
		t.Errorf("subtitles folder made for a file with none: %v", err)
	}
}
