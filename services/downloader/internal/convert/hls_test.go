package convert

import (
	"bytes"
	"context"
	"encoding/binary"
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
	got, err := c.Convert(context.Background(), src, filepath.Join(t.TempDir(), "hls"), language)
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

func TestConvertPutsTheChosenLanguageFirst(t *testing.T) {
	RequireTools(t)
	src := sampleSource(t, 1, []string{"-c:v", "libx264", "-pix_fmt", "yuv420p"}, "ac3", "hin", "tam")
	got := convertSample(t, New(1), src, "ta")
	var langs []string
	for i, track := range got.Tracks {
		langs = append(langs, track.Language)
		if track.StreamIndex != i+1 || track.Default != (i == 0) || track.Codec != "ac3" || track.FallbackPath == "" {
			t.Errorf("track %d = %+v, want stream %d, AC-3 with a fallback, default only first", i, track, i+1)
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
			if _, err := c.Convert(context.Background(), src, dir, ""); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()

	if overlapped() {
		t.Error("two ffmpeg runs overlapped with one conversion slot")
	}
	all := runs()
	// Each conversion writes its video piece, and per AC-3 track a piece and its fallback.
	if len(all) != 2+2*(1+2) {
		t.Errorf("ffmpeg ran %d times, want 8: %v", len(all), all)
	}
	encodes := 0
	for _, args := range all {
		encodes += strings.Count(args, "libx264")
	}
	if encodes != 2 {
		t.Errorf("the video encoder ran %d times for two conversions, want 2", encodes)
	}
}

func TestVideoPieceArgsCopyOrEncodeByTheRule(t *testing.T) {
	const fragments = " -movflags +frag_keyframe+empty_moov+default_base_moof -min_frag_duration 2000000 -f mp4 out.mp4"
	for _, tc := range []struct {
		name  string
		v     Stream
		codec string
	}{
		{"HEVC is copied under hvc1", Stream{Index: 1, Codec: "hevc", PixelFormat: "yuv420p10le"}, "-c:v copy -tag:v hvc1"},
		{"Dolby Vision 5 is copied under dvh1 with its header", Stream{Index: 1, Codec: "hevc", PixelFormat: "yuv420p10le", DolbyVisionProfile: 5},
			"-c:v copy -tag:v dvh1 -strict unofficial"},
		{"Dolby Vision 7 is copied under hvc1", Stream{Index: 1, Codec: "hevc", PixelFormat: "yuv420p10le", DolbyVisionProfile: 7}, "-c:v copy -tag:v hvc1"},
		{"Dolby Vision 8 is copied under hvc1", Stream{Index: 1, Codec: "hevc", PixelFormat: "yuv420p10le", DolbyVisionProfile: 8}, "-c:v copy -tag:v hvc1"},
		{"8-bit H.264 is copied", Stream{Index: 1, Codec: "h264", PixelFormat: "yuv420p"}, "-c:v copy"},
		{"10-bit H.264 is encoded", Stream{Index: 1, Codec: "h264", PixelFormat: "yuv420p10le"},
			"-c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p -force_key_frames expr:gte(t,n_forced*2)"},
	} {
		want := "-nostdin -v error -y -i in.mkv -map 0:1 -an -sn -dn -map_chapters -1 " + tc.codec + fragments
		if got := strings.Join(videoPieceArgs("in.mkv", tc.v, "out.mp4"), " "); got != want {
			t.Errorf("%s: args =\n%s\nwant\n%s", tc.name, got, want)
		}
	}
}

// dolbyVisionSource writes a 1-second HEVC source whose MP4 header claims the Dolby Vision
// profile given. ffmpeg cannot encode Dolby Vision, so the header box is added by hand.
func dolbyVisionSource(t *testing.T, profile byte) string {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "movie.mp4")
	args := []string{"-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10",
		"-f", "lavfi", "-i", "sine=duration=1", "-c:v", "libx265", "-pix_fmt", "yuv420p10le",
		"-tag:v", "hvc1", "-c:a", "aac", dst}
	if out, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	b, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	// Version 1.0, then the profile, level 6, and that it has an RPU and a base layer.
	config := box("dvcC", []byte{1, 0, profile << 1, 0x35}, make([]byte, 20))
	// The header goes at the end of the video's sample entry, and every box around it grows. The
	// video is the first track, and the moov box is last, so no frame moves.
	at, end := 0, 0
	for _, name := range []string{"moov", "trak", "mdia", "minf", "stbl", "stsd", "hvc1"} {
		at += bytes.Index(b[at:], []byte(name))
		size := binary.BigEndian.Uint32(b[at-4:])
		end = at - 4 + int(size)
		binary.BigEndian.PutUint32(b[at-4:], size+uint32(len(config)))
	}
	if err := os.WriteFile(dst, slices.Insert(b, end, config...), 0o644); err != nil {
		t.Fatal(err)
	}
	return dst
}

func TestConvertKeepsTheDolbyVisionHeaderOfProfile5Only(t *testing.T) {
	if err := CheckTools(); err != nil {
		t.Skipf("skipping: %v (install ffmpeg to run conversion tests)", err)
	}
	for _, tc := range []struct {
		profile, stored byte
		tag             string
	}{
		{profile: 5, stored: 5, tag: "dvh1"},
		{profile: 8, stored: 0, tag: "hvc1"},
	} {
		got := convertSample(t, New(1), dolbyVisionSource(t, tc.profile), "")
		if got.DolbyVisionProfile != int(tc.profile) {
			t.Fatalf("source profile = %d, want %d", got.DolbyVisionProfile, tc.profile)
		}
		streams, err := Probe(context.Background(), got.VideoPath)
		if err != nil {
			t.Fatal(err)
		}
		if p := streams[0].DolbyVisionProfile; p != int(tc.stored) {
			t.Errorf("profile %d: video piece's header names profile %d, want %d", tc.profile, p, tc.stored)
		}
		b, err := os.ReadFile(got.VideoPath)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Contains(b, []byte(tc.tag)) {
			t.Errorf("profile %d: video piece is not tagged %s", tc.profile, tc.tag)
		}
	}
}

func TestAudioPieceArgsCopyOrEncodeByTheRule(t *testing.T) {
	pieces := audioPieces([]Stream{
		{Index: 2, Type: "audio", Codec: "aac", Channels: 2},
		{Index: 3, Type: "audio", Codec: "eac3", Channels: 8},
		{Index: 4, Type: "audio", Codec: "dts", Channels: 8},
		{Index: 5, Type: "audio", Codec: "mp3", Channels: 2},
	})
	codecArgs := func(args []string) []string {
		i := slices.Index(args, "-c:a")
		j := slices.Index(args, "-movflags")
		return args[i:j]
	}
	want := [][]string{
		{"-c:a", "copy"},
		{"-c:a", "copy"},
		{"-c:a", "eac3", "-ac", "6", "-b:a", "640k"},
		{"-c:a", "aac", "-ac", "2", "-b:a", "192k"},
	}
	for i, p := range pieces {
		args := audioPieceArgs("in.mkv", p, "out.mp4")
		if got := codecArgs(args); !slices.Equal(got, want[i]) {
			t.Errorf("piece %d codec args = %v, want %v", i, got, want[i])
		}
		if j := slices.Index(args, "-map"); j < 0 || args[j+1] != "0:"+strconv.Itoa(p.stream.Index) {
			t.Errorf("piece %d args = %v, want the source stream mapped", i, args)
		}
	}
	if got := codecArgs(aacFallbackArgs("in.mkv", pieces[1].stream, "out.mp4")); !slices.Equal(got, []string{"-c:a", "aac", "-ac", "6", "-b:a", "384k"}) {
		t.Errorf("7.1 E-AC-3 fallback args = %v, want 5.1 AAC", got)
	}
}

// track is one audio stream of a sample source.
type track struct {
	codec, layout, language, title string
	comment                        bool
}

// sampleTracks writes a 1-second source with H.264 video and the given audio streams, each a
// tone encoded by its codec in its channel layout, and probes its audio back.
func sampleTracks(t *testing.T, tracks ...track) (string, []Stream) {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "movie.mkv")
	args := []string{"-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10"}
	for range tracks {
		args = append(args, "-f", "lavfi", "-i", "sine=duration=1:sample_rate=48000")
	}
	args = append(args, "-map", "0", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-strict", "-2")
	for i, tr := range tracks {
		n := strconv.Itoa(i)
		args = append(args, "-map", strconv.Itoa(i+1), "-filter:a:"+n, "aformat=channel_layouts="+tr.layout, "-c:a:"+n, tr.codec)
		if tr.language != "" {
			args = append(args, "-metadata:s:a:"+n, "language="+tr.language)
		}
		if tr.title != "" {
			args = append(args, "-metadata:s:a:"+n, "title="+tr.title)
		}
		if tr.comment {
			args = append(args, "-disposition:a:"+n, "comment")
		}
	}
	if out, err := exec.Command("ffmpeg", append(args, dst)...).CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	streams, err := Probe(context.Background(), dst)
	if err != nil {
		t.Fatal(err)
	}
	return dst, audioOrder(streams, "")
}

// piece is what the rule makes of one stream: its index, codec, channels, whether it has an
// AAC fallback, and whether it is the default.
type piece struct {
	index    int
	codec    string
	channels int
	fallback bool
	def      bool
}

func describePieces(pieces []audioPiece) []piece {
	out := make([]piece, len(pieces))
	for i, p := range pieces {
		out[i] = piece{p.index, p.codec, p.channels, p.fallback, p.isDefault}
	}
	return out
}

func TestSurroundRuleOnProbedStreams(t *testing.T) {
	RequireTools(t)
	cases := []struct {
		name   string
		tracks []track
		want   []piece
	}{
		{"AAC is copied with no fallback", []track{{codec: "aac", layout: "stereo"}},
			[]piece{{1, "aac", 2, false, true}}},
		{"E-AC-3 is copied with a 5.1 fallback", []track{{codec: "eac3", layout: "5.1"}},
			[]piece{{1, "eac3", 6, true, true}}},
		{"AC-3 is copied with a stereo fallback", []track{{codec: "ac3", layout: "stereo"}},
			[]piece{{1, "ac3", 2, true, true}}},
		{"TrueHD with a same-language AC-3 5.1 is dropped",
			[]track{{codec: "truehd", layout: "5.1", language: "eng"}, {codec: "ac3", layout: "5.1", language: "eng"}},
			[]piece{{2, "ac3", 6, true, true}}},
		{"TrueHD with an untagged AC-3 5.1 and no tag of its own is dropped",
			[]track{{codec: "ac3", layout: "5.1"}, {codec: "truehd", layout: "5.1"}},
			[]piece{{1, "ac3", 6, true, true}}},
		{"TrueHD beside a commentary AC-3 becomes E-AC-3",
			[]track{{codec: "truehd", layout: "5.1", language: "eng"}, {codec: "ac3", layout: "5.1", language: "eng", comment: true}},
			[]piece{{1, "eac3", 6, true, true}, {2, "ac3", 6, true, false}}},
		{"TrueHD beside a commentary-titled E-AC-3 becomes E-AC-3",
			[]track{{codec: "truehd", layout: "5.1", language: "eng"}, {codec: "eac3", layout: "5.1", language: "eng", title: "Director's Commentary"}},
			[]piece{{1, "eac3", 6, true, true}, {2, "eac3", 6, true, false}}},
		{"TrueHD beside another language's AC-3 becomes E-AC-3",
			[]track{{codec: "truehd", layout: "5.1", language: "eng"}, {codec: "ac3", layout: "5.1", language: "fre"}},
			[]piece{{1, "eac3", 6, true, true}, {2, "ac3", 6, true, false}}},
		{"TrueHD beside a stereo AC-3 becomes E-AC-3",
			[]track{{codec: "truehd", layout: "5.1", language: "eng"}, {codec: "ac3", layout: "stereo", language: "eng"}},
			[]piece{{1, "eac3", 6, true, true}, {2, "ac3", 2, true, false}}},
		{"DTS becomes 5.1 E-AC-3", []track{{codec: "dca", layout: "5.1"}},
			[]piece{{1, "eac3", 6, true, true}}},
		{"stereo DTS becomes stereo E-AC-3", []track{{codec: "dca", layout: "stereo"}},
			[]piece{{1, "eac3", 2, true, true}}},
		{"FLAC becomes 5.1 AAC", []track{{codec: "flac", layout: "5.1"}},
			[]piece{{1, "aac", 6, false, true}}},
		{"7.1 PCM becomes 5.1 AAC", []track{{codec: "pcm_s16le", layout: "7.1"}},
			[]piece{{1, "aac", 6, false, true}}},
		{"MP3 becomes AAC", []track{{codec: "libmp3lame", layout: "stereo"}},
			[]piece{{1, "aac", 2, false, true}}},
		{"Opus becomes AAC", []track{{codec: "libopus", layout: "stereo"}},
			[]piece{{1, "aac", 2, false, true}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, audio := sampleTracks(t, tc.tracks...)
			if got := describePieces(audioPieces(audio)); !slices.Equal(got, tc.want) {
				t.Errorf("pieces = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestSurroundRuleDropsSevenOneTrueHDForItsCompanion(t *testing.T) {
	// The encoders make at most 5.1, so a 7.1 TrueHD remux is described by hand. Its English
	// TrueHD goes first, so its AC-3 companion becomes the default.
	audio := []Stream{
		{Index: 1, Type: "audio", Codec: "truehd", Channels: 8, Language: "eng"},
		{Index: 2, Type: "audio", Codec: "ac3", Channels: 6, Language: "fre"},
		{Index: 3, Type: "audio", Codec: "ac3", Channels: 6, Language: "eng"},
		{Index: 4, Type: "audio", Codec: "eac3", Channels: 8, Language: "eng", Title: "Commentary"},
	}
	want := []piece{{2, "ac3", 6, true, false}, {3, "ac3", 6, true, true}, {4, "eac3", 8, true, false}}
	if got := describePieces(audioPieces(audio)); !slices.Equal(got, want) {
		t.Errorf("pieces = %+v, want %+v", got, want)
	}
}

func TestConvertKeepsSurroundWithAACFallbacks(t *testing.T) {
	RequireTools(t)
	src, _ := sampleTracks(t,
		track{codec: "eac3", layout: "5.1", language: "eng"},
		track{codec: "ac3", layout: "stereo", language: "fre"},
		track{codec: "dca", layout: "5.1", language: "ger"},
		track{codec: "aac", layout: "stereo", language: "spa"},
	)
	got := convertSample(t, New(1), src, "")
	want := []struct {
		codec            string
		channels         int
		fallbackChannels int
	}{{"eac3", 6, 6}, {"ac3", 2, 2}, {"eac3", 6, 6}, {"aac", 2, 0}}
	if len(got.Tracks) != len(want) {
		t.Fatalf("tracks = %+v, want %d", got.Tracks, len(want))
	}
	for i, tr := range got.Tracks {
		w := want[i]
		if tr.Codec != w.codec || tr.Channels != w.channels || tr.StreamIndex != i+1 {
			t.Errorf("track %d = %+v, want stream %d %s with %d channels", i, tr, i+1, w.codec, w.channels)
		}
		probeOne(t, tr.Path, w.codec, w.channels)
		if w.fallbackChannels == 0 {
			if tr.FallbackPath != "" {
				t.Errorf("track %d has fallback %s, want none", i, tr.FallbackPath)
			}
			continue
		}
		probeOne(t, tr.FallbackPath, "aac", w.fallbackChannels)
	}
}

// probeOne checks that an HLS audio piece is a fragmented MP4 holding one stream of codec with
// the given channels.
func probeOne(t *testing.T, path, codec string, channels int) {
	t.Helper()
	streams, err := Probe(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if len(streams) != 1 || streams[0].Codec != codec || streams[0].Channels != channels {
		t.Errorf("%s streams = %+v, want one %s stream with %d channels", filepath.Base(path), streams, codec, channels)
	}
	if fragments(t, path) == 0 {
		t.Errorf("%s has no fragments", filepath.Base(path))
	}
}
