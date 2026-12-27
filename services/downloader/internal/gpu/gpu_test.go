package gpu

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// fakeFFmpeg puts a shell script named ffmpeg on PATH, alone.
func fakeFFmpeg(t *testing.T, script string) {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, constants.FFmpegBinary), []byte("#!/bin/sh\n"+script+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
}

func TestProbeReportsEachFeature(t *testing.T) {
	all := Support{QuickSyncH264: true, QuickSyncHEVC: true, Libplacebo: true}
	cases := map[string]struct {
		broken string
		want   Support
	}{
		"all work":          {"nothing", all},
		"h264 broken":       {"h264_qsv", Support{QuickSyncHEVC: true, Libplacebo: true}},
		"hevc broken":       {"hevc_qsv", Support{QuickSyncH264: true, Libplacebo: true}},
		"libplacebo broken": {"libplacebo", Support{QuickSyncH264: true, QuickSyncHEVC: true}},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			fakeFFmpeg(t, `case "$*" in *`+c.broken+`*) echo "no such device" >&2; exit 1 ;; esac`)
			var logs bytes.Buffer
			if got := Probe(t.Context(), slog.New(slog.NewTextHandler(&logs, nil))); got != c.want {
				t.Errorf("Probe = %+v, want %+v", got, c.want)
			}
			if logged := strings.Contains(logs.String(), "no such device"); logged != (c.want != all) {
				t.Errorf("logs = %q", logs.String())
			}
		})
	}
}

func TestProbeWithoutFFmpeg(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	if got := Probe(t.Context(), slog.New(slog.DiscardHandler)); got != (Support{}) {
		t.Errorf("Probe = %+v, want nothing working", got)
	}
}

func TestProbeGivesUpOnAHungDriver(t *testing.T) {
	fakeFFmpeg(t, "exec /bin/sleep 60")
	start := time.Now()
	if got := probe(t.Context(), slog.New(slog.DiscardHandler), 50*time.Millisecond); got != (Support{}) {
		t.Errorf("probe = %+v, want nothing working", got)
	}
	if took := time.Since(start); took > 10*time.Second {
		t.Errorf("probe took %s", took)
	}
}
