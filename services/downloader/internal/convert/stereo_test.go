package convert

import (
	"bytes"
	"context"
	"errors"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// ffmpegOut runs ffmpeg and returns what it printed.
func ffmpegOut(t *testing.T, args ...string) string {
	t.Helper()
	out, err := exec.Command("ffmpeg", append([]string{"-y", "-hide_banner", "-nostats"}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("ffmpeg %v: %v: %s", args, err, out)
	}
	return string(out)
}

// numbers lists what the group of re matches in s.
func numbers(t *testing.T, re, s string) []float64 {
	t.Helper()
	var all []float64
	for _, m := range regexp.MustCompile(re).FindAllStringSubmatch(s, -1) {
		n, err := strconv.ParseFloat(m[1], 64)
		if err != nil {
			t.Fatal(err)
		}
		all = append(all, n)
	}
	return all
}

// storedAudio converts a source with two seconds more video than its 6 seconds of audio, which has
// the given channels, one aevalsrc expression each, and starts late seconds after the video. It
// returns the stored audio piece.
func storedAudio(t *testing.T, codec, layout string, late float64, channels []string, extra ...string) string {
	t.Helper()
	src := filepath.Join(t.TempDir(), "movie.mkv")
	args := []string{"-f", "lavfi", "-i", "testsrc=duration=8:size=64x48:rate=24",
		"-itsoffset", strconv.FormatFloat(late, 'f', -1, 64),
		"-f", "lavfi", "-i", "aevalsrc='" + strings.Join(channels, "|") + "':c=" + layout + ":s=48000:d=6",
		"-map", "0", "-map", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", codec, "-b:a", "640k"}
	ffmpegOut(t, append(append(args, extra...), src)...)
	return convertSample(t, New(1), src, "").Tracks[0].Path
}

func stereoFallback(t *testing.T, stored string) string {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "stereo.mp4")
	if err := New(1).StereoFallback(context.Background(), stored, dst); err != nil {
		t.Fatal(err)
	}
	return dst
}

// span is when a file's sound starts and ends, and edges when each silence in it does.
func span(t *testing.T, path string) (start, end float64, edges []float64) {
	t.Helper()
	out, err := exec.Command("ffprobe", "-v", "error", "-show_entries", "stream=start_time,duration", "-of", "default=nk=1:nw=1", path).Output()
	if err != nil {
		t.Fatal(err)
	}
	n := numbers(t, `([\d.]+)`, string(out))
	edges = numbers(t, `silence_(?:start|end): ([\d.]+)`, ffmpegOut(t, "-copyts", "-i", path, "-af", "silencedetect=n=-30dB:d=0.2", "-f", "null", "-"))
	return n[0], n[0] + n[1], edges
}

func TestStereoFallbackKeepsTheStoredTracksTimes(t *testing.T) {
	RequireTools(t)
	beeps := []string{"0.5*sin(2*PI*880*t)*lt(mod(t,1),0.1)", "0", "0", "0", "0", "0"}
	const aacFrame = 1024.0 / 48000
	for _, tt := range []struct {
		name, codec string
		late        float64
		// gap drops the audio of these seconds from the source.
		gap string
	}{
		{"E-AC-3 from the start", "eac3", 0, ""},
		{"E-AC-3 half a second late", "eac3", 0.5, ""},
		{"AAC from the start", "aac", 0, ""},
		{"AAC half a second late", "aac", 0.5, ""},
		{"AC-3 late and with a gap", "ac3", 0.5, "2,4"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var extra []string
			if tt.gap != "" {
				extra = []string{"-bsf:a", "noise=drop='between(pts*tb," + tt.gap + ")'"}
			}
			stored := storedAudio(t, tt.codec, "5.1", tt.late, beeps, extra...)
			wantStart, wantEnd, wantEdges := span(t, stored)
			if math.Abs(wantStart-tt.late) > 0.03 {
				t.Fatalf("the stored track starts at %.3f, want %.3f for this test to mean anything", wantStart, tt.late)
			}
			start, end, edges := span(t, stereoFallback(t, stored))
			// AAC begins with a frame of silence and comes in whole frames.
			if math.Abs(start-wantStart) > 1.5*aacFrame || math.Abs(end-wantEnd) > 1.5*aacFrame {
				t.Errorf("fallback runs from %.3f to %.3f, want the stored track's %.3f to %.3f", start, end, wantStart, wantEnd)
			}
			if len(wantEdges) < 6 || len(edges) != len(wantEdges) {
				t.Fatalf("beeps start and end at %v, want them as in the stored track, %v", edges, wantEdges)
			}
			for i := range edges[:len(edges)-1] {
				if math.Abs(edges[i]-wantEdges[i]) > 0.01 {
					t.Errorf("beeps start and end at %v, want %v", edges, wantEdges)
					break
				}
			}
		})
	}
}

func TestStereoFallbackKeepsDialogueAndDoesNotClip(t *testing.T) {
	RequireTools(t)
	const loud = "0.95*sin(2*PI*300*t)"
	peaks := func(t *testing.T, codec, layout string, channels []string) []float64 {
		// Decoded as floats, since 16-bit samples would hide how far over full scale a peak is.
		out := ffmpegOut(t, "-i", stereoFallback(t, storedAudio(t, codec, layout, 0, channels)), "-af", "astats=measure_overall=none:measure_perchannel=Peak_level", "-c:a", "pcm_f32le", "-f", "null", "-")
		got := numbers(t, `Peak level dB: (-?[\d.]+|-inf)`, out)
		if len(got) != 2 {
			t.Fatalf("peaks = %v, want one for each of two channels: %s", got, out)
		}
		return got
	}
	for _, tt := range []struct {
		codec, layout string
		channels      int
		// centre is the level ffmpeg mixes the centre channel in at. The test's E-AC-3 names its own.
		centre float64
	}{{"eac3", "5.1", 6, -4.5}, {"aac", "5.1", 6, -3}, {"aac", "7.1", 8, -3}} {
		t.Run(tt.codec+" "+tt.layout, func(t *testing.T) {
			// The third channel is the centre one.
			centre := slices.Repeat([]string{"0"}, tt.channels)
			centre[2] = loud
			for _, peak := range peaks(t, tt.codec, tt.layout, centre) {
				if want := -0.5 + tt.centre; math.Abs(peak-want) > 0.5 {
					t.Errorf("dialogue at -0.5 dB peaks at %.1f dB on one side, want %.1f", peak, want)
				}
			}
			for _, peak := range peaks(t, tt.codec, tt.layout, slices.Repeat([]string{loud}, tt.channels)) {
				if peak > 0 || peak < -3 {
					t.Errorf("every channel at once peaks at %.1f dB, want just under 0", peak)
				}
			}
		})
	}
}

func TestStereoFallbackFailsForATrackThatCannotBeDecoded(t *testing.T) {
	RequireTools(t)
	stored := storedAudio(t, "eac3", "5.1", 0, slices.Repeat([]string{"0.2*sin(880*t)"}, 6))
	raw, err := os.ReadFile(stored)
	if err != nil {
		t.Fatal(err)
	}
	// The frames are junk and the file around them is whole.
	for pos, size := int64(0), int64(len(raw)); pos < size; {
		kind, header, length, err := boxAt(bytes.NewReader(raw), pos, size)
		if err != nil {
			t.Fatal(err)
		}
		if kind == "mdat" {
			copy(raw[pos+header:pos+length], bytes.Repeat([]byte{0x5a}, int(length-header)))
		}
		pos += length
	}
	if err := os.WriteFile(stored, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	err = New(1).StereoFallback(context.Background(), stored, filepath.Join(t.TempDir(), "stereo.mp4"))
	var exit *exec.ExitError
	if !errors.As(err, &exit) || !exit.Exited() {
		t.Errorf("fallback of junk = %v, want ffmpeg's own failure", err)
	}
}
