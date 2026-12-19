package relay

import (
	"bytes"
	"context"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

const assHeader = `[Script Info]
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`

// makeSubtitledMKV writes a 24 second H.264 and AC-3 MKV with keyframes every 2 seconds and
// two ASS tracks: English titled Full, and forced Japanese with no title.
func makeSubtitledMKV(t *testing.T) []byte {
	t.Helper()
	dir := t.TempDir()
	english := assHeader +
		"Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,one {\\i1}two{\\i0}\n" +
		"Dialogue: 0,0:00:05.00,0:00:07.00,Default,,0,0,0,,straddle\n" +
		"Dialogue: 0,0:00:10.20,0:00:10.80,Default,,0,0,0,,ten\n" +
		"Dialogue: 0,0:00:13.00,0:00:14.00,Default,,0,0,0,,thirteen\n" +
		"Dialogue: 0,0:00:20.00,0:00:21.00,Default,,0,0,0,,twenty\n"
	japanese := assHeader +
		"Dialogue: 0,0:00:14.00,0:00:15.00,Default,,0,0,0,,sign\n"
	if err := os.WriteFile(filepath.Join(dir, "en.ass"), []byte(english), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "ja.ass"), []byte(japanese), 0o600); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(dir, "anime.mkv")
	args := []string{
		"-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=24:size=160x120:rate=30",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=24:sample_rate=48000",
		"-i", filepath.Join(dir, "en.ass"),
		"-i", filepath.Join(dir, "ja.ass"),
		"-map", "0", "-map", "1", "-map", "2", "-map", "3",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0",
		"-c:a", "ac3", "-ac", "2",
		"-c:s", "ass",
		"-metadata:s:s:0", "language=eng", "-metadata:s:s:0", "title=Full",
		"-metadata:s:s:1", "language=jpn", "-disposition:s:1", "forced",
		dst,
	}
	if out, err := exec.Command(constants.FFmpegBinary, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg failed: %v\n%s", err, out)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// serveHLSJob serves data as the test job and waits until the relay prepares HLS.
func serveHLSJob(t *testing.T, r *Relay, m Media) {
	t.Helper()
	serve(r, m)
	if err := r.WaitServable(context.Background(), testJob, "", false, false); err != nil {
		t.Fatalf("WaitServable = %v", err)
	}
}

var cueLine = regexp.MustCompile(`(?m)^[\d:.]+ --> [\d:.]+\n(.+)$`)

// cueTexts lists the first text line of each cue in a WebVTT body.
func cueTexts(vtt string) []string {
	var out []string
	for _, m := range cueLine.FindAllStringSubmatch(vtt, -1) {
		out = append(out, m[1])
	}
	return out
}

func TestMasterPlaylistListsTextSubtitleTracks(t *testing.T) {
	mkv := makeSubtitledMKV(t)
	r, clock := newTestRelay(t)
	serveHLSJob(t, r, newDemandMedia("anime.mkv", mkv, int64(len(mkv))))
	tok := validToken(t, clock, testJob)

	rec := get(t, r, "/v1/jobs/"+testJob+"/index.m3u8?token="+tok, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("master status = %d", rec.Code)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("master Cache-Control = %q, want no-store", got)
	}
	master := rec.Body.String()
	for _, want := range []string{
		`#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI="subs-0.m3u8?token=` + tok + `"`,
		`#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Japanese (Forced)",LANGUAGE="ja",DEFAULT=NO,AUTOSELECT=NO,FORCED=YES,URI="subs-1.m3u8?token=` + tok + `"`,
		`SUBTITLES="subs"`,
		"\nvideo.m3u8?token=" + tok + "\n",
	} {
		if !strings.Contains(master, want) {
			t.Errorf("master missing %q:\n%s", want, master)
		}
	}
	if strings.Contains(master, "DEFAULT=YES") || strings.Contains(master, "AUTOSELECT=YES") {
		t.Errorf("master lets the player autoselect a track:\n%s", master)
	}

	video := get(t, r, "/v1/jobs/"+testJob+"/video.m3u8?token="+tok, nil).Body.String()
	subRec := get(t, r, "/v1/jobs/"+testJob+"/subs-0.m3u8?token="+tok, nil)
	if subRec.Code != http.StatusOK || subRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("subtitle playlist status = %d, Cache-Control = %q", subRec.Code, subRec.Header().Get("Cache-Control"))
	}
	sub := subRec.Body.String()
	if !strings.Contains(sub, "#EXT-X-PLAYLIST-TYPE:VOD") || !strings.Contains(sub, "#EXT-X-ENDLIST") {
		t.Errorf("indexed subtitle playlist is not a finished VOD:\n%s", sub)
	}
	if got, want := extinfs(sub), extinfs(video); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("subtitle segments %v differ from video segments %v", got, want)
	}
	if !strings.Contains(sub, "subs-0-2.vtt?token="+tok) {
		t.Errorf("subtitle playlist missing tokened fragment link:\n%s", sub)
	}
	if strings.Contains(sub, "#EXT-X-MAP") {
		t.Errorf("subtitle playlist has an init segment:\n%s", sub)
	}
}

func extinfs(playlist string) []string {
	var out []string
	for line := range strings.SplitSeq(playlist, "\n") {
		if strings.HasPrefix(line, "#EXTINF:") {
			out = append(out, line)
		}
	}
	return out
}

func TestSubtitleFragmentsHoldOverlappingCues(t *testing.T) {
	mkv := makeSubtitledMKV(t)
	r, clock := newTestRelay(t)
	m := newDemandMedia("anime.mkv", mkv, int64(len(mkv)))
	serveHLSJob(t, r, m)
	tok := validToken(t, clock, testJob)

	r.mu.Lock()
	segs := r.jobs[testJob].hls.segments
	r.mu.Unlock()
	if len(segs) != 4 || segs[1].Start != 6*time.Second || segs[2].Start != 12*time.Second {
		t.Fatalf("segments = %v, want 6 second segments on the 2 second keyframes", segs)
	}

	// Only the start is on disk: fragment 2 must fetch its own bytes player-first.
	m.mu.Lock()
	m.readyUntil = 1024
	m.mu.Unlock()

	cases := []struct {
		name string
		want []string
	}{
		{"subs-0-0.vtt", []string{"one <i>two</i>", "straddle"}},
		{"subs-0-1.vtt", []string{"straddle", "ten"}},
		{"subs-0-2.vtt", []string{"thirteen"}},
		{"subs-1-2.vtt", []string{"sign"}},
		{"subs-1-0.vtt", nil},
	}
	for _, tc := range cases {
		rec := get(t, r, "/v1/jobs/"+testJob+"/"+tc.name+"?token="+tok, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d: %s", tc.name, rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Content-Type"); got != constants.RelayHLSSubtitleContentType {
			t.Errorf("%s Content-Type = %q", tc.name, got)
		}
		body := rec.Body.String()
		if !strings.HasPrefix(body, "WEBVTT\n"+constants.RelayHLSTimestampMap+"\n") {
			t.Errorf("%s missing WebVTT header with timestamp map:\n%s", tc.name, body)
		}
		if got := cueTexts(body); strings.Join(got, "|") != strings.Join(tc.want, "|") {
			t.Errorf("%s cues = %q, want %q\n%s", tc.name, got, tc.want, body)
		}
	}

	for _, name := range []string{"subs-2.m3u8", "subs-2-0.vtt", "subs-0-99.vtt"} {
		if rec := get(t, r, "/v1/jobs/"+testJob+"/"+name+"?token="+tok, nil); rec.Code != http.StatusNotFound {
			t.Errorf("%s status = %d, want 404", name, rec.Code)
		}
	}
}

func TestMP4WithAACAndMovTextServesHLSWithSubtitles(t *testing.T) {
	dir := t.TempDir()
	srt := "1\n00:00:01,000 --> 00:00:03,000\nhello\n\n2\n00:00:13,000 --> 00:00:14,000\nlater\n"
	if err := os.WriteFile(filepath.Join(dir, "en.srt"), []byte(srt), 0o600); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(dir, "movie.mp4")
	args := []string{
		"-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=18:size=160x120:rate=30",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=18:sample_rate=48000",
		"-i", filepath.Join(dir, "en.srt"),
		"-map", "0", "-map", "1", "-map", "2",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0",
		"-c:a", "aac", "-ac", "2",
		"-c:s", "mov_text", "-metadata:s:s:0", "language=eng",
		"-movflags", "+faststart",
		dst,
	}
	if out, err := exec.Command(constants.FFmpegBinary, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg failed: %v\n%s", err, out)
	}
	mp4, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	r, clock := newTestRelay(t)
	serveHLSJob(t, r, newDemandMedia("movie.mp4", mp4, int64(len(mp4))))
	tok := validToken(t, clock, testJob)

	master := get(t, r, "/v1/jobs/"+testJob+"/index.m3u8?token="+tok, nil).Body.String()
	want := `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI="subs-0.m3u8?token=` + tok + `"`
	if !strings.Contains(master, want) || !strings.Contains(master, `SUBTITLES="subs"`) {
		t.Fatalf("master missing the mov_text track:\n%s", master)
	}
	for name, cues := range map[string][]string{"subs-0-0.vtt": {"hello"}, "subs-0-2.vtt": {"later"}} {
		rec := get(t, r, "/v1/jobs/"+testJob+"/"+name+"?token="+tok, nil)
		if got := cueTexts(rec.Body.String()); rec.Code != http.StatusOK || strings.Join(got, "|") != strings.Join(cues, "|") {
			t.Errorf("%s: status %d, cues %q, want %q", name, rec.Code, got, cues)
		}
	}
	for _, name := range []string{"video.m3u8", "init.mp4", "seg-0.m4s"} {
		if rec := get(t, r, "/v1/jobs/"+testJob+"/"+name+"?token="+tok, nil); rec.Code != http.StatusOK || rec.Body.Len() == 0 {
			t.Errorf("%s: status %d, %d bytes", name, rec.Code, rec.Body.Len())
		}
	}
}

func TestUnindexedSubtitlePlaylistsGrowWithVideo(t *testing.T) {
	full := makeSubtitledMKV(t)
	idx := bytes.LastIndex(full, []byte{0x1c, 0x53, 0xbb, 0x6b})
	if idx <= 0 {
		t.Fatal("test MKV had no trailing Cues element to strip")
	}
	mkv := full[:idx]
	r, clock := newTestRelay(t)
	m := newDemandMedia("nocues.mkv", mkv, int64(len(mkv)))
	serveHLSJob(t, r, m)
	tok := validToken(t, clock, testJob)

	m.mu.Lock()
	m.readyUntil = int64(len(mkv)) / 2
	m.mu.Unlock()
	video := get(t, r, "/v1/jobs/"+testJob+"/video.m3u8?token="+tok, nil).Body.String()
	sub := get(t, r, "/v1/jobs/"+testJob+"/subs-0.m3u8?token="+tok, nil).Body.String()
	if !strings.Contains(sub, "#EXT-X-PLAYLIST-TYPE:EVENT") || strings.Contains(sub, "#EXT-X-ENDLIST") {
		t.Fatalf("half-downloaded subtitle playlist is not an open EVENT playlist:\n%s", sub)
	}
	if got, want := extinfs(sub), extinfs(video); len(got) == 0 || strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("subtitle segments %v differ from video segments %v", got, want)
	}
}

func TestFileWithoutTextSubtitlesGetsVideoOnlyMaster(t *testing.T) {
	mkv := makeTestVideo(t, "plain.mkv", 6, "libx264", "yuv420p", "ac3", nil)
	r, clock := newTestRelay(t)
	serveHLSJob(t, r, newDemandMedia("plain.mkv", mkv, int64(len(mkv))))
	tok := validToken(t, clock, testJob)
	master := get(t, r, "/v1/jobs/"+testJob+"/index.m3u8?token="+tok, nil).Body.String()
	if strings.Contains(master, "#EXT-X-MEDIA") || strings.Contains(master, "SUBTITLES=") {
		t.Errorf("master lists subtitles for a file without any:\n%s", master)
	}
	if !strings.Contains(master, "#EXT-X-STREAM-INF:BANDWIDTH=") || !strings.Contains(master, "video.m3u8?token="+tok) {
		t.Errorf("master missing the video variant:\n%s", master)
	}
	if rec := get(t, r, "/v1/jobs/"+testJob+"/subs-0.m3u8?token="+tok, nil); rec.Code != http.StatusNotFound {
		t.Errorf("subtitle playlist status = %d, want 404", rec.Code)
	}
}

func TestSubtitlePathsNeedAToken(t *testing.T) {
	r, clock := newTestRelay(t)
	other := validToken(t, clock, "another-job")
	for _, name := range []string{"video.m3u8", "subs-0.m3u8", "subs-0-1.vtt"} {
		for _, query := range []string{"", "?token=" + other, "?token=forged"} {
			if rec := get(t, r, "/v1/jobs/"+testJob+"/"+name+query, nil); rec.Code != http.StatusForbidden {
				t.Errorf("%s%s status = %d, want 403", name, query, rec.Code)
			}
		}
	}
}

func TestFilterCues(t *testing.T) {
	in := "WEBVTT\r\n\r\n" +
		"00:11.000 --> 00:11.500\r\nbefore\r\n\r\n" +
		"00:11.900 --> 00:12.100\r\nacross start\r\n\r\n" +
		"00:13.000 --> 00:14.000 align:start\r\ninside\r\nsecond line\r\n\r\n" +
		"00:17.999 --> 00:19.000\r\nacross end\r\n\r\n" +
		"00:18.000 --> 00:19.000\r\nafter\r\n\r\n" +
		"01:00:13.000 --> 01:00:14.000\r\nan hour later\r\n"
	got := string(filterCues([]byte(in), 12*time.Second, 18*time.Second))
	want := "WEBVTT\n" + constants.RelayHLSTimestampMap + "\n" +
		"\n00:11.900 --> 00:12.100\nacross start\n" +
		"\n00:13.000 --> 00:14.000 align:start\ninside\nsecond line\n" +
		"\n00:17.999 --> 00:19.000\nacross end\n"
	if got != want {
		t.Errorf("filterCues =\n%q\nwant\n%q", got, want)
	}
	if d, ok := parseCueTime("01:00:13.250"); !ok || d != time.Hour+13250*time.Millisecond {
		t.Errorf("parseCueTime(01:00:13.250) = %v, %v", d, ok)
	}
}

func TestParseSubtitleName(t *testing.T) {
	cases := []struct {
		name     string
		n, i     int
		playlist bool
		ok       bool
	}{
		{"subs-0.m3u8", 0, 0, true, true},
		{"subs-12.m3u8", 12, 0, true, true},
		{"subs-1-7.vtt", 1, 7, false, true},
		{"subs-.m3u8", 0, 0, false, false},
		{"subs-1.vtt", 0, 0, false, false},
		{"subs-1-.vtt", 0, 0, false, false},
		{"subs-a-1.vtt", 0, 0, false, false},
		{"subs-1-2.m4s", 0, 0, false, false},
		{"seg-1.m4s", 0, 0, false, false},
	}
	for _, tc := range cases {
		n, i, playlist, ok := parseSubtitleName(tc.name)
		if ok != tc.ok || (ok && (n != tc.n || i != tc.i || playlist != tc.playlist)) {
			t.Errorf("parseSubtitleName(%q) = (%d, %d, %v, %v), want (%d, %d, %v, %v)",
				tc.name, n, i, playlist, ok, tc.n, tc.i, tc.playlist, tc.ok)
		}
	}
}

func TestTrackNamesAreUniqueAndSafe(t *testing.T) {
	got := trackNames([]subtitleStream{
		{language: "en", label: "Signs \"&\" Songs"},
		{language: "en", label: "English [SDH]"},
		{language: "es-419", label: "Español (Latinoamérica)", forced: true},
		{language: "pt-BR"},
		{language: "pt-BR"},
		{},
	})
	want := []string{
		"English (Signs & Songs)",
		"English (CC)",
		"Spanish (Latin America, Forced)",
		"Portuguese (Brazil) (1)",
		"Portuguese (Brazil) (2)",
		"Unknown",
	}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("trackNames = %q, want %q", got, want)
	}
}
