package convert

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// RequireOCRTools skips a test when the tools that read picture subtitles are missing. The
// downloader image has them; run these tests inside it to cover OCR itself.
func RequireOCRTools(t *testing.T) {
	t.Helper()
	RequireTools(t)
	if err := CheckOCRTools(); err != nil {
		t.Skipf("skipping: %v (install mkvtoolnix and subtile-ocr to run OCR tests)", err)
	}
}

// The test files holding one picture track each, made by the scripts beside them.
const (
	dvdFixture = "dvdsub.mks"
	pgsFixture = "pgssub.mks"
)

// pictureSample writes a file with the picture track of the testdata fixture in pictureLang
// and, when textLang is set, a text track in textLang, and returns its path.
func pictureSample(t *testing.T, fixture, pictureLang, textLang string) string {
	t.Helper()
	dir := t.TempDir()
	src := filepath.Join(dir, "source", "Movie.mkv")
	if err := os.MkdirAll(filepath.Dir(src), 0o700); err != nil {
		t.Fatal(err)
	}
	args := []string{"-v", "error", "-i", filepath.Join("testdata", fixture)}
	maps := []string{"-map", "0", "-metadata:s:s:0", "language=" + pictureLang}
	if textLang != "" {
		srtPath := filepath.Join(dir, "in.srt")
		if err := os.WriteFile(srtPath, []byte(srt), 0o600); err != nil {
			t.Fatal(err)
		}
		args = append(args, "-i", srtPath)
		maps = append(maps, "-map", "1", "-metadata:s:s:1", "language="+textLang)
	}
	args = append(append(args, maps...), "-c", "copy", src)
	if out, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	return src
}

func TestOCRStreamsPicksEnglishPictures(t *testing.T) {
	streams := []Stream{
		{Index: 1, Type: "subtitle", Codec: "subrip", Language: "eng"},
		{Index: 2, Type: "subtitle", Codec: "dvd_subtitle", Language: "eng"},
		{Index: 3, Type: "subtitle", Codec: "dvd_subtitle", Language: "fre"},
		{Index: 4, Type: "subtitle", Codec: "hdmv_pgs_subtitle", Language: "eng"},
		{Index: 5, Type: "subtitle", Codec: "dvd_subtitle"},
	}
	if got := ocrStreams(streams); len(got) != 2 || got[0].Index != 2 || got[1].Index != 4 {
		t.Errorf("picked %+v, want streams 2 and 4", got)
	}
}

func TestSubtitlesReadsEnglishPictureTracksWithOCR(t *testing.T) {
	RequireOCRTools(t)
	for name, fixture := range map[string]string{"dvd": dvdFixture, "blu-ray": pgsFixture} {
		t.Run(name, func(t *testing.T) {
			src := pictureSample(t, fixture, "eng", "")
			subs, err := New(1).Subtitles(context.Background(), src, filepath.Join(t.TempDir(), "subtitles"))
			if err != nil {
				t.Fatal(err)
			}
			if len(subs) != 1 || subs[0].Language != "en" || subs[0].Label != "" {
				t.Fatalf("subs = %+v, want one English track labeled by language only", subs)
			}
			body, err := os.ReadFile(subs[0].Path)
			if err != nil {
				t.Fatal(err)
			}
			// The file starts at its first cue, half a second in, so the second cue lands 2 seconds
			// in. Its time shows the track keeps its timing.
			for _, line := range []string{"WEBVTT", "Hello from the test", "00:02.000 -->", "The second line reads well"} {
				if !strings.Contains(string(body), line) {
					t.Errorf("track lacks %q:\n%s", line, body)
				}
			}
			if entries, _ := os.ReadDir(filepath.Dir(subs[0].Path)); len(entries) != 1 {
				t.Errorf("OCR left work files behind: %v", entries)
			}
		})
	}
}

func TestSubtitlesHandsBlurayPicturesToOCRAsSup(t *testing.T) {
	RequireTools(t)
	// mkvextract fails here, so the track is read only if the raw sup file goes straight to OCR.
	fakeOCRTools(t, "exit 2", `case "$5" in *.sup) [ -s "$5" ] && printf '1\n00:00:00,000 --> 00:00:01,000\nRead by OCR\n' > "$4";; esac`)
	src := pictureSample(t, pgsFixture, "eng", "")
	subs, err := New(1).Subtitles(context.Background(), src, filepath.Join(t.TempDir(), "subtitles"))
	if err != nil {
		t.Fatal(err)
	}
	if len(subs) != 1 || subs[0].Language != "en" {
		t.Fatalf("subs = %+v, want only the OCR track", subs)
	}
	if body, _ := os.ReadFile(subs[0].Path); !strings.Contains(string(body), "Read by OCR") {
		t.Errorf("kept track is not the OCR one: %q", body)
	}
}

func TestSubtitlesKeepsEnglishTextOverPictures(t *testing.T) {
	RequireTools(t)
	src := pictureSample(t, dvdFixture, "eng", "eng")
	// OCR would fail without its tools, or add a second track with them, so a clean single text
	// track shows it never ran.
	subs, err := New(1).Subtitles(context.Background(), src, filepath.Join(t.TempDir(), "subtitles"))
	if err != nil {
		t.Fatal(err)
	}
	if len(subs) != 1 || subs[0].Language != "en" {
		t.Fatalf("subs = %+v, want only the English text track", subs)
	}
	if body, _ := os.ReadFile(subs[0].Path); !strings.Contains(string(body), "Hello") {
		t.Errorf("kept track is not the text one: %q", body)
	}
}

func TestSubtitlesSkipsPicturesInOtherLanguages(t *testing.T) {
	RequireTools(t)
	src := pictureSample(t, dvdFixture, "fre", "")
	subs, err := New(1).Subtitles(context.Background(), src, filepath.Join(t.TempDir(), "subtitles"))
	if err != nil || len(subs) != 0 {
		t.Errorf("subs = %+v, err = %v, want none", subs, err)
	}
}

// fakeOCRTools puts scripts named mkvextract and subtile-ocr first on PATH.
func fakeOCRTools(t *testing.T, mkvextract, subtileOCR string) {
	t.Helper()
	fake := t.TempDir()
	for bin, body := range map[string]string{"mkvextract": mkvextract, "subtile-ocr": subtileOCR} {
		if err := os.WriteFile(filepath.Join(fake, bin), []byte("#!/bin/sh\n"+body+"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", fake+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func TestSubtitlesReadsPicturesWhenTheEnglishTextTrackFails(t *testing.T) {
	RequireTools(t)
	// mkvextract exits with 1 after warnings alone, which must not drop the track.
	fakeOCRTools(t, "exit 1", `printf '1\n00:00:00,000 --> 00:00:01,000\nRead by OCR\n' > "$4"`)
	src := pictureSample(t, dvdFixture, "eng", "")
	if err := os.WriteFile(filepath.Join(filepath.Dir(src), "Movie.en.srt"), []byte("\x00\x01not subtitles\xff"), 0o600); err != nil {
		t.Fatal(err)
	}
	subs, err := New(1).Subtitles(context.Background(), src, filepath.Join(t.TempDir(), "subtitles"))
	if err == nil {
		t.Error("broken English text track reported no error")
	}
	if len(subs) != 1 || subs[0].Language != "en" {
		t.Fatalf("subs = %+v, want only the OCR track", subs)
	}
	if body, _ := os.ReadFile(subs[0].Path); !strings.Contains(string(body), "Read by OCR") {
		t.Errorf("kept track is not the OCR one: %q", body)
	}
}

func TestSubtitlesReadsPicturesBesideAForcedEnglishTrack(t *testing.T) {
	RequireTools(t)
	fakeOCRTools(t, "", `printf '1\n00:00:00,000 --> 00:00:01,000\nRead by OCR\n' > "$4"`)
	src := pictureSample(t, dvdFixture, "eng", "")
	if err := os.WriteFile(filepath.Join(filepath.Dir(src), "Movie.en.forced.srt"), []byte(srt), 0o600); err != nil {
		t.Fatal(err)
	}
	subs, err := New(1).Subtitles(context.Background(), src, filepath.Join(t.TempDir(), "subtitles"))
	if err != nil {
		t.Fatal(err)
	}
	if len(subs) != 2 || !subs[0].Forced || subs[1].Forced || subs[1].Language != "en" {
		t.Fatalf("subs = %+v, want the forced text track and the OCR track", subs)
	}
}

func TestSubtitlesLeavesOutOCRTrackPastItsCap(t *testing.T) {
	RequireTools(t)
	fakeOCRTools(t, "exec sleep 30", "exec sleep 30")
	src := pictureSample(t, dvdFixture, "eng", "fre")
	c := New(1)
	c.limits.ocr = 300 * time.Millisecond

	start := time.Now()
	subs, err := c.Subtitles(context.Background(), src, filepath.Join(t.TempDir(), "subtitles"))
	if took := time.Since(start); took > 10*time.Second {
		t.Errorf("took %s, want the cap to stop OCR", took)
	}
	if len(subs) != 1 || subs[0].Language != "fr" {
		t.Errorf("subs = %+v, want only the French text track", subs)
	}
	if err == nil || !strings.Contains(err.Error(), "cap") {
		t.Errorf("err = %v, want the OCR cap", err)
	}
	if errors.Is(err, ErrStalled) {
		t.Errorf("err = %v reads as stalled, which would requeue the job", err)
	}
	if c.Queue().Running != 0 {
		t.Error("OCR kept its conversion slot")
	}
}
