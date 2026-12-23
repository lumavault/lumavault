package convert

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/gpu"
)

var (
	copy480 = Copy{Width: 854, Height: 480, AverageBitrate: 1_500_000, MaxBitrate: 2_250_000}
	copy360 = Copy{Width: 640, Height: 360, AverageBitrate: 700_000, MaxBitrate: 1_000_000}
)

// clip makes a short video with ffmpeg and returns its converted video piece, as Convert writes
// it. The Matroska step rounds frame times to milliseconds, as in most downloads.
func clip(t *testing.T, input string, args ...string) string {
	t.Helper()
	RequireTools(t)
	dir := t.TempDir()
	src := filepath.Join(dir, "in.mkv")
	args = append([]string{"-v", "error", "-f", "lavfi", "-i", input}, append(args, src)...)
	if out, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("make clip: %v: %s", err, out)
	}
	video := filepath.Join(dir, "video.mp4")
	streams, duration, err := probe(context.Background(), defaultLimits, src)
	if err != nil {
		t.Fatal(err)
	}
	if err := runFFmpeg(context.Background(), defaultLimits, watch{duration: duration}, videoPieceArgs(src, streams[0], video)); err != nil {
		t.Fatal(err)
	}
	return video
}

// makeCopies encodes every chunk of the copies of video and returns the finished job.
func makeCopies(t *testing.T, chunk time.Duration, video string, copies ...Copy) *Copies {
	t.Helper()
	c := New(1)
	c.limits.copyChunk = chunk
	j, err := c.StartCopies(context.Background(), video, filepath.Join(t.TempDir(), "copies"), copies)
	if err != nil {
		t.Fatal(err)
	}
	for !j.Done() {
		if err := j.EncodeNext(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	return j
}

func layoutOf(t *testing.T, path string) fragmented {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	l, err := readFragments(f, info.Size())
	if err != nil {
		t.Fatal(err)
	}
	return l
}

// shownTimes lists when each frame of a file is shown, in order.
func shownTimes(l fragmented) []int64 {
	var all []int64
	for _, f := range l.fragments {
		all = append(all, f.showTimes()...)
	}
	slices.Sort(all)
	return all
}

// checkLinesUp fails unless every fragment of the copy starts and lasts as the original's does
// and every frame is shown at its old time.
func checkLinesUp(t *testing.T, original, copied string) {
	t.Helper()
	want, got := layoutOf(t, original), layoutOf(t, copied)
	if got.timescale != want.timescale || len(got.fragments) != len(want.fragments) {
		t.Fatalf("copy has %d fragments at timescale %d, want %d at %d", len(got.fragments), got.timescale, len(want.fragments), want.timescale)
	}
	for i, w := range want.fragments {
		g := got.fragments[i]
		if g.decodeStart != w.decodeStart || g.showStart() != w.showStart() || g.duration() != w.duration() {
			t.Errorf("fragment %d: decode start %d, shown %d, duration %d; want %d, %d, %d",
				i, g.decodeStart, g.showStart(), g.duration(), w.decodeStart, w.showStart(), w.duration())
		}
	}
	if !slices.Equal(shownTimes(got), shownTimes(want)) {
		t.Errorf("frames are not shown at the original's times")
	}
	// A full decode finds a broken join or a wrong frame offset.
	out, err := exec.Command("ffmpeg", "-v", "warning", "-i", copied, "-fps_mode", "passthrough", "-enc_time_base", "demux", "-f", "null", "-").CombinedOutput()
	if err != nil || len(out) > 0 {
		t.Errorf("decode: %v: %s", err, out)
	}
}

// peakRate is the most bits per second any 2 seconds of the file use.
func peakRate(t *testing.T, path string) float64 {
	t.Helper()
	l := layoutOf(t, path)
	type frame struct{ at, bits int64 }
	var frames []frame
	for _, f := range l.fragments {
		for i, at := range f.showTimes() {
			frames = append(frames, frame{at, int64(f.samples[i].size) * 8})
		}
	}
	slices.SortFunc(frames, func(a, b frame) int { return int(a.at - b.at) })
	var sum, most int64
	first := 0
	for _, f := range frames {
		sum += f.bits
		for f.at-frames[first].at >= 2*l.timescale {
			sum -= frames[first].bits
			first++
		}
		most = max(most, sum)
	}
	return float64(most) / 2
}

func TestCopiesLineUpWithTheOriginal(t *testing.T) {
	const picture = "testsrc2=s=1280x720:r=24000/1001:d=16"
	for name, args := range map[string][]string{
		"h264 with uneven keyframes": {"-c:v", "libx264", "-preset", "ultrafast", "-bf", "2", "-pix_fmt", "yuv420p",
			"-force_key_frames", "0,1,3.1,7,7.5,12.3"},
		// Frames shown just before a keyframe are stored after it, across chunk borders too.
		"hevc with open groups": {"-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
			"-x265-params", "log-level=error:open-gop=1:keyint=60:min-keyint=60:bframes=4:b-adapt=0:scenecut=0"},
		// No reordering, so the original's first frame has no room before it.
		"av1": {"-c:v", "libsvtav1", "-preset", "12", "-g", "60", "-pix_fmt", "yuv420p"},
		// The last frame is held for longer than the last fragment lasts.
		"held last frame": {"-vf", "select='lt(t,11.5)+gte(t,15.9)'", "-fps_mode", "passthrough", "-c:v", "libx264", "-bf", "3", "-g", "48", "-sc_threshold", "0", "-pix_fmt", "yuv420p"},
		// ffmpeg guesses another frame rate for the later chunks.
		"changing frame rate": {"-vf", "fps=60,select='gte(t,8)+not(mod(n,3))'", "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "ultrafast", "-g", "40", "-pix_fmt", "yuv420p"},
		// Its keyframe interval passes the usual keyint of 600 frames.
		"sixty frames per second": {"-r", "60", "-c:v", "libx264", "-preset", "ultrafast", "-g", "700", "-keyint_min", "700", "-sc_threshold", "0", "-pix_fmt", "yuv420p"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			video := clip(t, picture, args...)
			j := makeCopies(t, 5*time.Second, video, copy480, copy360)
			for i, path := range j.Paths {
				checkLinesUp(t, video, path)
				q := probeVideo(t, path)
				if want := j.copies[i]; q["width"] != itoa(want.Width) || q["height"] != itoa(want.Height) || q["sample_aspect_ratio"] != "1:1" {
					t.Errorf("copy %d is %s", i, q)
				}
			}
		})
	}
}

func itoa(n int) string { return strconv.Itoa(n) }

// probeVideo reads the first video stream's properties, as ffprobe names them.
func probeVideo(t *testing.T, path string) map[string]string {
	t.Helper()
	out, err := exec.Command("ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-of", "default=nw=1", path).Output()
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]string{}
	for line := range strings.Lines(string(out)) {
		key, value, _ := strings.Cut(strings.TrimSpace(line), "=")
		found[key] = value
	}
	return found
}

func TestHDRCopiesComeOutInStandardRange(t *testing.T) {
	RequireTools(t)
	filters, err := exec.Command("ffmpeg", "-hide_banner", "-filters").Output()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(filters), " zscale ") {
		t.Skip("skipping: this ffmpeg has no zscale filter")
	}
	for name, tc := range map[string]struct {
		transfer string
		toneMap  ToneMap
	}{"pq": {"smpte2084", ToneMapPQ}, "hlg": {"arib-std-b67", ToneMapHLG}} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			video := clip(t, "testsrc2=s=1280x720:r=24:d=5", "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
				"-x265-params", "log-level=error:keyint=48:colorprim=bt2020:transfer="+tc.transfer+":colormatrix=bt2020nc")
			large, small := copy480, copy360
			large.ToneMap, small.ToneMap = tc.toneMap, tc.toneMap
			for _, path := range makeCopies(t, time.Minute, video, large, small).Paths {
				checkLinesUp(t, video, path)
				q := probeVideo(t, path)
				for key, want := range map[string]string{"codec_name": "h264", "pix_fmt": "yuv420p", "color_range": "tv",
					"color_space": "bt709", "color_transfer": "bt709", "color_primaries": "bt709"} {
					if q[key] != want {
						t.Errorf("%s: %s = %q, want %q", filepath.Base(path), key, q[key], want)
					}
				}
			}
		})
	}
}

func TestCopiesStayUnderTheirCap(t *testing.T) {
	// Calm for 8 seconds and then noise, which is where an encoder spends all it saved up. The
	// chunks are cut right there, in the middle of the calm part, and in the noise.
	video := clip(t, "color=c=gray:s=1280x720:r=24:d=8,format=yuv420p[a];nullsrc=s=1280x720:r=24:d=12,format=yuv420p,noise=alls=60:allf=t[b];[a][b]concat=n=2:v=1",
		"-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-g", "48", "-keyint_min", "48", "-sc_threshold", "0")
	for _, chunk := range []time.Duration{time.Minute, 4 * time.Second, 6 * time.Second} {
		t.Run(chunk.String(), func(t *testing.T) {
			t.Parallel()
			j := makeCopies(t, chunk, video, copy480, copy360)
			for i, path := range j.Paths {
				got, most := peakRate(t, path), float64(j.copies[i].MaxBitrate)
				t.Logf("peak %.0f of %.0f", got, most)
				if got > most {
					t.Errorf("%s peaks at %.0f bits per second, over its cap of %.0f", filepath.Base(path), got, most)
				}
				if got < most/3 {
					t.Errorf("%s peaks at only %.0f, so this clip tests nothing", filepath.Base(path), got)
				}
			}
		})
	}
}

func TestInterlacedOriginalsKeepTheirFrameTimes(t *testing.T) {
	video := clip(t, "testsrc2=s=720x576:r=50:d=6,interlace", "-c:v", "libx264", "-preset", "ultrafast", "-flags", "+ildct+ilme",
		"-x264-params", "tff=1", "-g", "50", "-pix_fmt", "yuv420p")
	j := makeCopies(t, time.Minute, video, copy360)
	checkLinesUp(t, video, j.Paths[0])
	if got := probeVideo(t, j.Paths[0])["field_order"]; got != "progressive" {
		t.Errorf("field_order = %q, want progressive", got)
	}
}

func TestUntaggedHDCopiesKeepTheirColours(t *testing.T) {
	pixel := func(path string) []byte {
		out, err := exec.Command("ffmpeg", "-v", "error", "-i", path, "-frames:v", "1", "-vf", "crop=2:2", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-").Output()
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	// The second is a wide film with its black bars cropped off.
	for size, k := range map[string]Copy{"1280x720": copy360, "1280x536": {Width: 640, Height: 268, AverageBitrate: 700_000, MaxBitrate: 1_000_000}} {
		// An untagged HD picture is BT.709, so the copy must hold the same numbers.
		video := clip(t, "color=c=0x2060c0:s="+size+":r=24:d=3,scale=out_color_matrix=bt709,format=yuv420p,setparams=colorspace=unknown",
			"-c:v", "libx264", "-preset", "ultrafast")
		want, got := pixel(video), pixel(makeCopies(t, time.Minute, video, k).Paths[0])
		for i := range want {
			if d := int(want[i]) - int(got[i]); d < -2 || d > 2 {
				t.Fatalf("%s: pixel = %v, want %v", size, got, want)
			}
		}
	}
}

func TestAChunkHoldsTheHeavySlotOnlyWhileItRuns(t *testing.T) {
	video := clip(t, "testsrc2=s=320x180:r=24:d=6", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p")
	c := New(1)
	c.limits.copyChunk = 2 * time.Second
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{{Width: 160, Height: 90, AverageBitrate: 100_000, MaxBitrate: 150_000}})
	if err != nil {
		t.Fatal(err)
	}
	if err := j.EncodeNext(context.Background()); err != nil {
		t.Fatal(err)
	}
	if j.Done() {
		t.Fatal("done after the first of several chunks")
	}
	if err := c.heavy.acquire(context.Background()); err != nil {
		t.Fatalf("the slot is not free between chunks: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if err := j.EncodeNext(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("EncodeNext() beside another encode = %v, want it to wait", err)
	}
}

func TestAnOriginalGoesBeforeTheNextChunkOfARunningCopy(t *testing.T) {
	video := clip(t, "testsrc2=s=320x180:r=24:d=6", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p")
	c := New(1)
	c.limits.copyChunk = 2 * time.Second
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{{Width: 160, Height: 90, AverageBitrate: 100_000, MaxBitrate: 150_000}})
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var order []string
	ran := func(what string) int {
		mu.Lock()
		defer mu.Unlock()
		order = append(order, what)
		return len(order)
	}
	ctx := WithStages(WithPriority(context.Background(), PriorityNewCopy), func(Stage) {
		if ran("chunk") > 1 {
			return
		}
		// An original that needs an encode arrives while the first chunk runs.
		go func() {
			if err := c.heavy.acquire(context.Background()); err != nil {
				t.Error(err)
			}
			ran("original")
			c.heavy.release()
		}()
		waitFor(t, "the original to wait", func() bool { return c.Queue().Waiting == 1 })
	})
	for !j.Done() {
		if err := j.EncodeNext(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if want := []string{"chunk", "original", "chunk", "chunk"}; !slices.Equal(order, want) {
		t.Errorf("slot order = %v, want %v", order, want)
	}
	checkLinesUp(t, video, j.Paths[0])
	s := j.Stats()
	if s.Done != s.Length || (s.Length-6*time.Second).Abs() > 100*time.Millisecond || s.Took <= 0 || s.Encoder != "libx264" || s.StartedOver {
		t.Errorf("Stats() = %+v, want all 6 seconds made by libx264 in one go", s)
	}
	if got, want := float64(s.Peaks[0]), peakRate(t, j.Paths[0]); math.Abs(got-want) > want/20 {
		t.Errorf("Stats() peak = %.0f, want about %.0f", got, want)
	}
}

// fakeGPU puts an ffmpeg on PATH that swaps Quick Sync for x264 and x265, so a machine with no GPU
// can run it. Like Quick Sync, it plans its bits from the one frame rate ffmpeg reports. Once the file broken exists, every run whose arguments mention feature fails.
func fakeGPU(t *testing.T, broken, feature string) {
	t.Helper()
	RequireTools(t)
	real, err := exec.LookPath(constants.FFmpegBinary)
	if err != nil {
		t.Fatal(err)
	}
	fakeTools(t, `exec "`+strings.Replace(real, "ffmpeg", "ffprobe", 1)+`" "$@"`, `if [ -e "`+broken+`" ]; then case "$*" in *`+feature+`*) echo "device failed" >&2; exit 1;; esac; fi
case "$*" in *h264_qsv*) fixed=1;; *) fixed=0;; esac
for a; do shift
case "$a" in *fixed_frame_rate_flag=0) a="${a%0}$fixed";; h264_qsv) set -- "$@" libx264 -x264-params; a=force-cfr=1;; hevc_qsv) set -- "$@" libx265 -x265-params; a=scenecut=0:info=0:log-level=error;; veryslow) a=ultrafast;; -forced_idr) a=-forced-idr;; esac
set -- "$@" "$a"; done
exec "`+real+`" "$@"`)
}

func TestHEVCCopiesKeepHDR10(t *testing.T) {
	const mastering = "G(8500,39850)B(6550,2300)R(35400,14600)WP(15635,16450)L(10000000,1)"
	for name, tc := range map[string]struct{ transfer, params string }{
		"hdr10": {"smpte2084", ":hdr10=1:master-display=" + mastering + ":max-cll=462,284"},
		"hlg":   {"arib-std-b67", ""},
	} {
		t.Run(name, func(t *testing.T) {
			video := clip(t, "testsrc2=s=1280x720:r=24000/1001:d=9", "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
				"-x265-params", "log-level=error:open-gop=1:keyint=60:min-keyint=60:bframes=4:b-adapt=0:scenecut=0:colorprim=bt2020:transfer="+tc.transfer+":colormatrix=bt2020nc"+tc.params)
			fakeGPU(t, filepath.Join(t.TempDir(), "broken"), "_qsv")
			c := New(1).WithGPU(gpu.Support{QuickSyncHEVC: true}, slog.New(slog.DiscardHandler))
			c.limits.copyChunk = 4 * time.Second
			large, small := copy480, copy360
			large.HEVC, small.HEVC = true, true
			j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{large, small})
			if err != nil {
				t.Fatal(err)
			}
			for !j.Done() {
				if err := j.EncodeNext(context.Background()); err != nil {
					t.Fatal(err)
				}
			}
			want := hdrData(t, video, "frame_side_data")
			if tc.params != "" && (!strings.Contains(want, "Mastering display") || !strings.Contains(want, "max_content=462")) {
				t.Fatalf("the clip has no HDR10 metadata: %s", want)
			}
			for _, path := range j.Paths {
				checkLinesUp(t, video, path)
				q := probeVideo(t, path)
				for key, want := range map[string]string{"codec_name": "hevc", "codec_tag_string": "hvc1", "profile": "Main 10", "pix_fmt": "yuv420p10le",
					"level": "93", "color_space": "bt2020nc", "color_transfer": tc.transfer, "color_primaries": "bt2020", "sample_aspect_ratio": "1:1"} {
					if q[key] != want {
						t.Errorf("%s: %s = %q, want %q", filepath.Base(path), key, q[key], want)
					}
				}
				header, frame := hdrData(t, path, "stream_side_data"), hdrData(t, path, "frame_side_data")
				if header != want || frame != want {
					t.Errorf("%s: HDR10 metadata = %q in the header and %q in the first frame, want %q", filepath.Base(path), header, frame, want)
				}
			}
		})
	}
}

// hdrData reads the mastering display and light level data of a video's header or first frame.
func hdrData(t *testing.T, path, entries string) string {
	t.Helper()
	out, err := exec.Command("ffprobe", "-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_entries", entries, "-of", "default=nw=1", path).Output()
	if err != nil {
		t.Fatal(err)
	}
	var found strings.Builder
	for line := range strings.Lines(string(out)) {
		for _, key := range []string{"side_data_type=Mastering", "side_data_type=Content", "red_", "green_", "blue_", "white_", "min_lum", "max_"} {
			if strings.HasPrefix(line, key) {
				found.WriteString(line)
			}
		}
	}
	return found.String()
}

func TestHEVCCopiesNeedAWorkingGPU(t *testing.T) {
	video := clip(t, "testsrc2=s=640x360:r=24:d=6", "-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=error:keyint=48", "-pix_fmt", "yuv420p10le")
	k := Copy{Width: 320, Height: 180, HEVC: true, AverageBitrate: 300_000, MaxBitrate: 450_000}
	if _, err := New(1).StartCopies(context.Background(), video, t.TempDir(), []Copy{k}); !errors.Is(err, ErrNeedsGPU) {
		t.Errorf("StartCopies() without a GPU = %v, want ErrNeedsGPU", err)
	}
	broken := filepath.Join(t.TempDir(), "broken")
	fakeGPU(t, broken, "_qsv")
	c := New(1).WithGPU(gpu.Support{QuickSyncHEVC: true}, slog.New(slog.DiscardHandler))
	c.limits.copyChunk = 2 * time.Second
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{k})
	if err != nil {
		t.Fatal(err)
	}
	if err := j.EncodeNext(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(broken, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := j.EncodeNext(context.Background()); !errors.Is(err, ErrNeedsGPU) {
		t.Errorf("EncodeNext() on a broken GPU = %v, want ErrNeedsGPU", err)
	}
}

func TestCopiesStartOverOnTheCPUWhenTheGPUBreaks(t *testing.T) {
	video := clip(t, "testsrc2=s=640x360:r=24:d=6", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p")
	broken := filepath.Join(t.TempDir(), "broken")
	fakeGPU(t, broken, "_qsv")
	c := New(1).WithGPU(gpu.Support{QuickSyncH264: true}, slog.New(slog.DiscardHandler))
	c.limits.copyChunk = 2 * time.Second
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{{Width: 320, Height: 180, AverageBitrate: 300_000, MaxBitrate: 450_000}})
	if err != nil {
		t.Fatal(err)
	}
	if err := j.EncodeNext(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(broken, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := j.EncodeNext(context.Background()); err != nil {
		t.Fatalf("EncodeNext() on a broken GPU = %v, want a fresh start", err)
	}
	if j.next != 0 || j.gpu.QuickSyncH264 || c.gpuSupport().QuickSyncH264 {
		t.Fatalf("next = %d, gpu = %+v, want a start over on the CPU", j.next, j.gpu)
	}
	if s := j.Stats(); s.Done != 0 || s.Took != 0 || s.Encoder != "libx264" || !s.StartedOver {
		t.Fatalf("Stats() = %+v, want nothing made and a start over on libx264", s)
	}
	for !j.Done() {
		if err := j.EncodeNext(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	checkLinesUp(t, video, j.Paths[0])
}

func TestCopiesStartOverOnTheCPUWhenTheGPUBreaksTheirCap(t *testing.T) {
	// Noise takes every bit it is given. The jump from 20 to 60 frames per second comes after the
	// part ffmpeg takes the frame rate from.
	video := clip(t, "color=gray:s=640x360:r=60:d=24,noise=alls=60:allf=t", "-vf", "select='gte(t,16)+not(mod(n,3))'", "-fps_mode", "passthrough",
		"-c:v", "libx264", "-preset", "ultrafast", "-g", "40", "-pix_fmt", "yuv420p")
	fakeGPU(t, filepath.Join(t.TempDir(), "broken"), "_qsv")
	c := New(1).WithGPU(gpu.Support{QuickSyncH264: true}, slog.New(slog.DiscardHandler))
	c.limits.copyChunk = 6 * time.Second
	k := Copy{Width: 640, Height: 360, AverageBitrate: 1_000_000, MaxBitrate: 1_500_000}
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{k})
	if err != nil {
		t.Fatal(err)
	}
	made, startedOver := 0, 0
	for !j.Done() {
		if err := j.EncodeNext(context.Background()); err != nil {
			t.Fatal(err)
		}
		if j.next == 0 {
			startedOver++
		} else if startedOver == 0 {
			made++
		}
	}
	if made == 0 || startedOver != 1 || j.gpu.QuickSyncH264 {
		t.Errorf("%d chunks, then %d fresh starts, gpu = %+v; want the steady chunks kept, then one fresh start on the CPU", made, startedOver, j.gpu)
	}
	if !c.gpuSupport().QuickSyncH264 {
		t.Error("other videos lost the GPU too")
	}
	checkLinesUp(t, video, j.Paths[0])
	if got := peakRate(t, j.Paths[0]); got > float64(k.MaxBitrate) {
		t.Errorf("peak = %.0f bits per second, want at most %d", got, k.MaxBitrate)
	}
}

func TestAnHEVCCopyOverItsCapIsNamed(t *testing.T) {
	video := clip(t, "color=gray:s=640x360:r=24:d=4,noise=alls=60:allf=t", "-c:v", "libx264", "-preset", "ultrafast", "-g", "48", "-pix_fmt", "yuv420p")
	fakeGPU(t, filepath.Join(t.TempDir(), "broken"), "_qsv")
	c := New(1).WithGPU(gpu.Support{QuickSyncHEVC: true}, slog.New(slog.DiscardHandler))
	fits := Copy{Width: 320, Height: 180, HEVC: true, AverageBitrate: 40_000_000, MaxBitrate: 60_000_000}
	// Noise cannot be made this small.
	over := Copy{Width: 640, Height: 360, HEVC: true, AverageBitrate: 10_000, MaxBitrate: 15_000}
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{fits, over})
	if err != nil {
		t.Fatal(err)
	}
	var broke *OverCapError
	if err := j.EncodeNext(context.Background()); !errors.As(err, &broke) || broke.Copy != over {
		t.Errorf("EncodeNext() = %v, want an OverCapError for the 360p copy", err)
	}
	if j.next != 0 || j.startedOver {
		t.Errorf("next = %d, startedOver = %v; want no chunk made and no start over", j.next, j.startedOver)
	}
}

func TestCopiesStartOverWhenOnlyTheGPUToneMapBreaks(t *testing.T) {
	video := clip(t, "testsrc2=s=640x360:r=24:d=2", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p")
	broken := filepath.Join(t.TempDir(), "broken")
	if err := os.WriteFile(broken, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	fakeGPU(t, broken, "libplacebo")
	c := New(1).WithGPU(gpu.Support{QuickSyncH264: true, Libplacebo: true}, slog.New(slog.DiscardHandler))
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{{Width: 320, Height: 180, AverageBitrate: 300_000, MaxBitrate: 450_000, ToneMap: ToneMapPQ}})
	if err != nil {
		t.Fatal(err)
	}
	if err := j.EncodeNext(context.Background()); err != nil {
		t.Fatalf("EncodeNext() with a broken tone-map = %v, want a fresh start", err)
	}
	want := gpu.Support{QuickSyncH264: true}
	if j.next != 0 || j.gpu != want || c.gpuSupport() != want {
		t.Fatalf("next = %d, gpu = %+v, want a start over with only Quick Sync", j.next, j.gpu)
	}
	// Not run here, since the software tone-map needs a filter some ffmpeg builds lack.
	args := strings.Join(j.args(j.chunkEnd(), j.Paths), " ")
	if strings.Contains(args, "vulkan") || !strings.Contains(args, constants.SoftwareToneMap) || !strings.Contains(args, constants.QuickSyncH264Encoder) {
		t.Errorf("arguments after the start over = %s, want the software tone-map and Quick Sync", args)
	}
}

func TestABrokenToneMapDoesNotBringQuickSyncBack(t *testing.T) {
	video := clip(t, "testsrc2=s=640x360:r=24:d=2", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p")
	broken := filepath.Join(t.TempDir(), "broken")
	if err := os.WriteFile(broken, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	fakeGPU(t, broken, "libplacebo")
	c := New(1).WithGPU(gpu.Support{QuickSyncH264: true, Libplacebo: true}, slog.New(slog.DiscardHandler))
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{{Width: 320, Height: 180, AverageBitrate: 300_000, MaxBitrate: 450_000, ToneMap: ToneMapPQ}})
	if err != nil {
		t.Fatal(err)
	}
	// As after its copies broke their cap.
	j.gpu.QuickSyncH264 = false
	if err := j.EncodeNext(context.Background()); err != nil {
		t.Fatal(err)
	}
	if j.gpu != (gpu.Support{}) || !c.gpuSupport().QuickSyncH264 {
		t.Errorf("this video uses %+v and others %+v, want only others on Quick Sync", j.gpu, c.gpuSupport())
	}
}

func TestAFailureOnAWorkingGPUIsAFailedTry(t *testing.T) {
	video := clip(t, "testsrc2=s=640x360:r=24:d=6", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p")
	broken := filepath.Join(t.TempDir(), "broken")
	fakeGPU(t, broken, "_qsv")
	c := New(1).WithGPU(gpu.Support{QuickSyncH264: true}, slog.New(slog.DiscardHandler))
	c.limits.copyChunk = 2 * time.Second
	j, err := c.StartCopies(context.Background(), video, t.TempDir(), []Copy{{Width: 320, Height: 180, AverageBitrate: 300_000, MaxBitrate: 450_000}})
	if err != nil {
		t.Fatal(err)
	}
	if err := j.EncodeNext(context.Background()); err != nil {
		t.Fatal(err)
	}
	// The next chunk cannot be read, which is no fault of the GPU.
	j.video += ".gone"
	made := j.next
	if err := j.EncodeNext(context.Background()); err == nil || j.next != made || !c.gpuSupport().QuickSyncH264 {
		t.Fatalf("EncodeNext() = %v at %d, want the try to fail and the GPU kept", err, j.next)
	}
	j.video = video
	for !j.Done() {
		if err := j.EncodeNext(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	checkLinesUp(t, video, j.Paths[0])
}

func TestBackgroundRunsGiveWay(t *testing.T) {
	seen := filepath.Join(t.TempDir(), "seen")
	fakeTools(t, "", `echo $(ps -o nice= -p $$) > "`+seen+`"; cat /proc/self/oom_score_adj >> "`+seen+`" 2>/dev/null; echo "$1" >> "`+seen+`"`)
	bin, args := background([]string{"a b"})
	if err := run(context.Background(), bin, args, nil); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(seen)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(got)), "\n")
	if nice, err := strconv.Atoi(strings.TrimSpace(lines[0])); err != nil || nice < 19 {
		t.Errorf("ffmpeg ran at niceness %q, want the lowest priority", lines[0])
	}
	want := []string{"a b"}
	if _, err := os.Stat("/proc/self/oom_score_adj"); err == nil {
		want = []string{"1000", "a b"}
	}
	if !slices.Equal(lines[1:], want) {
		t.Errorf("ffmpeg saw %q, want %q", lines[1:], want)
	}
}
