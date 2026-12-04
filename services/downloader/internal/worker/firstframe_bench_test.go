package worker

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/relay"
)

// firstFrameBenchEnv turns on TestFirstFrameOnSlowSwarm. It takes minutes, so make test skips it.
// Run it with: LUMAVAULT_FIRST_FRAME_BENCH=5 go test ./internal/worker -run FirstFrame -v -timeout 60m
// where the value is the number of runs per case.
const firstFrameBenchEnv = "LUMAVAULT_FIRST_FRAME_BENCH"

// slowSwarm is four uneven local seeders that add up to 512 KiB/s, the C0 relay spike's speed.
var slowSwarm = []int{192 << 10, 160 << 10, 96 << 10, 64 << 10}

// benchPieceLength matches what release groups pick for multi-gigabyte files.
const benchPieceLength = 1 << 20

// TestFirstFrameOnSlowSwarm measures how long a Play now job takes, from claim to the player
// getting what it needs for a first frame, over a slow swarm. The file case reads the first
// 1 MiB of a faststart MP4. The HLS case loads the playlist, init segment and first segment of
// an MKV with AC-3 audio.
func TestFirstFrameOnSlowSwarm(t *testing.T) {
	runs, _ := strconv.Atoi(os.Getenv(firstFrameBenchEnv))
	if runs <= 0 {
		t.Skipf("set %s to the number of runs per case", firstFrameBenchEnv)
	}
	mp4 := makeBenchMedia(t, "movie.mp4", "aac")
	mkv := makeBenchMedia(t, "movie.mkv", "ac3")
	cases := []struct {
		name  string
		file  string
		data  []byte
		reads []string
	}{
		{"file", "movie.mp4", mp4, []string{"stream"}},
		{"hls", "movie.mkv", mkv, []string{"index.m3u8", "video.m3u8", "init.mp4", "seg-0.m4s"}},
	}
	for _, c := range cases {
		seed := seedtest.Start(t, []seedtest.File{{Path: c.file, Data: c.data}},
			seedtest.Options{PieceLength: benchPieceLength, PeerRates: slowSwarm})
		marks := map[string][]time.Duration{}
		for i := range runs {
			got := firstFrameRun(t, seed, fmt.Sprintf("job-%s-%d", c.name, i), c.reads)
			for k, v := range got {
				marks[k] = append(marks[k], v)
			}
			t.Logf("%s run %d: %v", c.name, i, got)
		}
		for _, k := range append([]string{"served"}, c.reads...) {
			t.Logf("%s median %-10s %6.2fs over %d runs (min %.2fs, max %.2fs)", c.name, k,
				median(marks[k]).Seconds(), len(marks[k]), slices.Min(marks[k]).Seconds(), slices.Max(marks[k]).Seconds())
		}
	}
}

// firstFrameRun starts one Play now job with a fresh client and relay, and returns the time
// from the start to the relay being announced and to each player read finishing.
func firstFrameRun(t *testing.T, seed *seedtest.Seed, jobID string, reads []string) map[string]time.Duration {
	out := map[string]time.Duration{}
	t.Run(jobID, func(t *testing.T) {
		rl, err := relay.New([]byte(relaySecret), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(rl.Close)
		player := httptest.NewServer(rl)
		t.Cleanup(player.Close)
		fetcher := torrentFetcher(t)
		fetcher.Relay = rl
		api := newFakeAPI(asap(torrentJob(jobID, seed, 0)))

		begin := time.Now()
		h := start(t, api, fetcher, 1, options{relay: rl})
		defer h.shutdown()
		for {
			api.mu.Lock()
			served := api.serving[jobID] > 0
			api.mu.Unlock()
			if served {
				break
			}
			if time.Since(begin) > 5*time.Minute {
				t.Fatal("relay never served")
			}
			time.Sleep(5 * time.Millisecond)
		}
		out["served"] = time.Since(begin)
		tok := relayToken(t, jobID)
		for _, name := range reads {
			req, err := http.NewRequest(http.MethodGet, player.URL+"/v1/jobs/"+jobID+"/"+name+"?token="+tok, nil)
			if err != nil {
				t.Fatal(err)
			}
			if name == constants.RelayStreamName {
				req.Header.Set("Range", "bytes=0-"+strconv.Itoa(1<<20-1))
			}
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			n, err := io.Copy(io.Discard, res.Body)
			res.Body.Close()
			if err != nil || res.StatusCode/100 != 2 || n == 0 {
				t.Fatalf("%s: status %d, %d bytes, %v", name, res.StatusCode, n, err)
			}
			out[name] = time.Since(begin)
		}
	})
	return out
}

// makeBenchMedia encodes 60 seconds of noisy 480p H.264 at about 3 Mbit/s, so the bytes per
// second of video look like a real release and the first segment spans several pieces.
func makeBenchMedia(t *testing.T, name, acodec string) []byte {
	t.Helper()
	dst := filepath.Join(t.TempDir(), name)
	args := []string{
		"-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc2=duration=60:size=854x480:rate=24,noise=alls=30:allf=t",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=60:sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
		"-b:v", "3M", "-maxrate", "3M", "-bufsize", "6M", "-g", "48",
		"-c:a", acodec, "-ac", "2", "-b:a", "192k",
	}
	if filepath.Ext(name) == ".mp4" {
		args = append(args, "-movflags", "+faststart")
	}
	args = append(args, dst)
	if out, err := exec.Command(constants.FFmpegBinary, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg %s failed: %v\n%s", name, err, out)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func median(d []time.Duration) time.Duration {
	s := slices.Clone(d)
	slices.Sort(s)
	return s[len(s)/2]
}
