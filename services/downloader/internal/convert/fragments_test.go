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
	video := writeFMP4(t, 1000, 1, 500, 500)
	if _, err := New(1).StartCopies(context.Background(), video, t.TempDir(), []Copy{copy480}); !errors.Is(err, errBadFMP4) {
		t.Errorf("StartCopies() = %v, want errBadFMP4", err)
	}
}

// writeFMP4 writes a file whose fragments each hold one frame shown at the given time.
func writeFMP4(t *testing.T, timescale, width uint32, starts ...int64) string {
	t.Helper()
	var file bytes.Buffer
	file.Write(box("moov", box("trak", box("tkhd", u32s(width)), box("mdia", box("mdhd", u32s(0, 0, 0, timescale, 0))))))
	for i, start := range starts {
		f := fragment{track: 1, decodeStart: start, samples: []sample{{duration: 1000, size: 1}}}
		if err := writeFragment(&file, bytes.NewReader([]byte{0}), f, uint32(i+1)); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(t.TempDir(), "video.mp4")
	if err := os.WriteFile(path, file.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestJoinRefusesAChunkThatDoesNotLineUp(t *testing.T) {
	for name, tc := range map[string]struct {
		timescale  uint32
		chunk      string
		headerFrom string
		wantErr    error
	}{
		"moved as a whole":               {90_000, writeFMP4(t, 90_000, 1, 500, 1500, 2500), "", nil},
		"a fragment missing":             {90_000, writeFMP4(t, 90_000, 1, 0, 1000), "", ErrMisaligned},
		"another timescale":              {90_000, writeFMP4(t, 45_000, 1, 0, 1000, 2000), "", ErrMisaligned},
		"another header":                 {90_000, writeFMP4(t, 90_000, 1, 0, 1000, 2000), writeFMP4(t, 90_000, 2, 0), ErrMisaligned},
		"one tick off":                   {45_000, writeFMP4(t, 45_000, 1, 0, 1001, 2000), "", ErrMisaligned},
		"one tick off on a finer clock":  {180_000, writeFMP4(t, 180_000, 1, 0, 1001, 2000), "", nil},
		"three ticks off on a finer one": {180_000, writeFMP4(t, 180_000, 1, 0, 1003, 2000), "", ErrMisaligned},
	} {
		t.Run(name, func(t *testing.T) {
			original := layoutOf(t, writeFMP4(t, tc.timescale, 1, 0, 1000, 2000))
			path := filepath.Join(t.TempDir(), "copy.mp4")
			j := &Copies{original: original, copies: []Copy{copy480}, Paths: []string{path}, out: make([]copyOutput, 1)}
			if tc.headerFrom != "" {
				j.out[0].init = layoutOf(t, tc.headerFrom).init
			}
			if _, err := j.join(0, tc.chunk, 3); !errors.Is(err, tc.wantErr) {
				t.Fatalf("join() = %v, want %v", err, tc.wantErr)
			}
			if tc.wantErr != nil {
				return
			}
			for i, f := range layoutOf(t, path).fragments {
				if f.showStart() != original.fragments[i].showStart() {
					t.Errorf("fragment %d is shown at %d, want %d", i, f.showStart(), original.fragments[i].showStart())
				}
			}
		})
	}
}
