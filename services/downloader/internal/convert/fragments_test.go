package convert

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestRetimeAFilmEndingOnAFrameThatLastsNoTime(t *testing.T) {
	last := fragment{decodeStart: 960, samples: []sample{{offset: 40}}}
	made := fragment{decodeStart: 100, samples: []sample{{duration: 40, size: 7, offset: 80}}}
	got := retime(made, last, last.showStart()-made.showStart(), last.showStart()+last.duration())
	if got.decodeStart != 960 || got.showStart() != 1000 || got.duration() != 0 {
		t.Errorf("retime = %+v, want it on the original's times", got)
	}
}

func TestStartCopiesRefusesFragmentsOutOfOrder(t *testing.T) {
	var file bytes.Buffer
	file.Write(box("moov", box("trak", box("mdia", box("mdhd", u32s(0, 0, 0, 1000, 0))))))
	for i := range 2 {
		f := fragment{track: 1, decodeStart: 500, samples: []sample{{duration: 40, size: 1}}}
		if err := writeFragment(&file, bytes.NewReader([]byte{0}), f, uint32(i+1)); err != nil {
			t.Fatal(err)
		}
	}
	video := filepath.Join(t.TempDir(), "video.mp4")
	if err := os.WriteFile(video, file.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := New(1).StartCopies(context.Background(), video, t.TempDir(), []Copy{copy480}); !errors.Is(err, errBadFMP4) {
		t.Errorf("StartCopies() = %v, want errBadFMP4", err)
	}
}
