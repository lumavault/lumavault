package relay

import (
	"bytes"
	"context"
	"errors"
	"io"
	"testing"

	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

func audioStreams(languages ...string) []convert.Stream {
	streams := []convert.Stream{{Index: 0, Type: "video", Codec: "h264"}}
	for i, l := range languages {
		streams = append(streams, convert.Stream{Index: i + 1, Type: "audio", Codec: "aac", Language: l})
	}
	return streams
}

func TestMissingAudio(t *testing.T) {
	cases := []struct {
		name     string
		streams  []convert.Stream
		language string
		want     bool
	}{
		{"english only for japanese", audioStreams("eng"), "ja", true},
		{"two other languages", audioStreams("eng", "fre"), "ja", true},
		{"dual audio", audioStreams("eng", "jpn"), "ja", false},
		{"two-letter tag", audioStreams("ja"), "ja", false},
		{"untagged", audioStreams(""), "ja", false},
		{"und", audioStreams("und"), "ja", false},
		{"several languages", audioStreams("mul"), "ja", false},
		{"no audio tracks", audioStreams(), "ja", false},
		{"no language wanted", audioStreams("eng"), "", false},
	}
	for _, c := range cases {
		if got := missingAudio(c.streams, c.language); got != c.want {
			t.Errorf("%s: missingAudio = %v, want %v", c.name, got, c.want)
		}
	}
}

// audioArgs maps the test video's sine to one audio track per language, untagged for "".
func audioArgs(languages ...string) []string {
	args := []string{"-map", "0:v"}
	for range languages {
		args = append(args, "-map", "1:a")
	}
	for i, l := range languages {
		if l != "" {
			args = append(args, "-metadata:s:a:"+string(rune('0'+i)), "language="+l)
		}
	}
	return args
}

func TestCheckAudioReadsOnlyTheStart(t *testing.T) {
	const start = 32 << 10
	cases := []struct {
		name  string
		file  string
		langs []string
		wrong bool
	}{
		{"english only", "eng.mkv", []string{"eng"}, true},
		{"dual audio", "dual.mkv", []string{"eng", "jpn"}, false},
		{"untagged", "untagged.mkv", []string{""}, false},
	}
	for _, c := range cases {
		data := makeTestVideo(t, c.file, 2, "libx264", "yuv420p", "aac", audioArgs(c.langs...))
		if len(data) <= start {
			t.Fatalf("%s: sample is only %d bytes, too small to cut", c.name, len(data))
		}
		err := CheckAudio(context.Background(), io.LimitReader(bytes.NewReader(data), start), "ja")
		if got := errors.Is(err, ErrWrongAudio); got != c.wrong || (!c.wrong && err != nil) {
			t.Errorf("%s: CheckAudio = %v, want wrong audio %v", c.name, err, c.wrong)
		}
	}
}

func TestCheckAudioLetsAnUnreadableStartPass(t *testing.T) {
	// Without faststart the MP4's track list is written at its end, past the bytes read.
	data := makeTestVideo(t, "tail.mp4", 2, "libx264", "yuv420p", "aac", audioArgs("eng"))
	err := CheckAudio(context.Background(), io.LimitReader(bytes.NewReader(data), 32<<10), "ja")
	if err == nil || errors.Is(err, ErrWrongAudio) {
		t.Fatalf("CheckAudio = %v, want a read error that is not wrong audio", err)
	}
}

func TestWaitServableChecksAudio(t *testing.T) {
	data := makeTestVideo(t, "eng.mkv", 1, "libx264", "yuv420p", "aac", audioArgs("eng"))
	r, _ := newTestRelay(t)
	serve(r, newFakeMedia(t, data, int64(len(data))))
	if _, err := r.WaitServable(context.Background(), testJob, "ja", true, false); !errors.Is(err, ErrWrongAudio) {
		t.Fatalf("with the check on, WaitServable = %v, want ErrWrongAudio", err)
	}
	if _, err := r.WaitServable(context.Background(), testJob, "ja", false, false); err != nil {
		t.Fatalf("with the check off, WaitServable = %v, want it served", err)
	}
}

func TestWrongAudioBeatsUnservableVideo(t *testing.T) {
	// MPEG-4 Part 2 video needs re-encoding, which Wait for quality would otherwise store.
	data := makeTestVideo(t, "eng.mkv", 1, "mpeg4", "yuv420p", "aac", audioArgs("eng"))
	r, _ := newTestRelay(t)
	serve(r, newFakeMedia(t, data, int64(len(data))))
	if _, err := r.WaitServable(context.Background(), testJob, "ja", true, true); !errors.Is(err, ErrWrongAudio) {
		t.Fatalf("WaitServable = %v, want ErrWrongAudio", err)
	}
}
