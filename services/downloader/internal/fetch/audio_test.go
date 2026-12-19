package fetch

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/relay"
)

// englishMKV makes a small MKV whose only audio track is tagged English.
func englishMKV(t *testing.T) []byte {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "episode.mkv")
	gen := exec.Command(constants.FFmpegBinary, "-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=1:size=64x48:rate=10", "-f", "lavfi", "-i", "sine=duration=1",
		"-c:v", "mpeg4", "-c:a", "aac", "-metadata:s:a:0", "language=eng", dst)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg: %v\n%s", err, out)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestWhenReadyFetchChecksAudio(t *testing.T) {
	// The file is small enough to finish before its check runs, which must not skip it.
	seed := seedtest.Start(t, []seedtest.File{{Path: "episode.mkv", Data: englishMKV(t)}}, seedtest.Options{PieceLength: testPieceLength})
	index := uint32(0)
	for _, c := range []struct {
		language string
		check    bool
		wrong    bool
	}{
		{"ja", true, true},
		{"en", true, false},
		{"ja", false, false},
	} {
		task := torrentTask(seed.InfoHash, &index, seed.Tracker)
		task.AudioLanguage, task.CheckAudio = c.language, c.check
		_, err := leecher(t).Fetch(context.Background(), task, t.TempDir(), &fakeSpace{}, &choiceRecorder{})
		if got := errors.Is(err, relay.ErrWrongAudio); got != c.wrong || (!c.wrong && err != nil) {
			t.Errorf("%s with check %v: Fetch = %v, want wrong audio %v", c.language, c.check, err, c.wrong)
		}
	}
}
