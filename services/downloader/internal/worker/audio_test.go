package worker

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent/seedtest"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/relay"
)

// makeAudioMKV makes an MKV of about 9 MB, with one audio track per language, untagged for
// "". Noisy lossless video keeps it big, so a check of its start ends long before the rest.
func makeAudioMKV(t *testing.T, languages ...string) []byte {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "episode.mkv")
	args := []string{
		"-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=30,noise=alls=60:allf=t",
		"-f", "lavfi", "-i", "sine=duration=3:sample_rate=48000",
		"-map", "0:v",
	}
	for range languages {
		args = append(args, "-map", "1:a")
	}
	for i, l := range languages {
		if l != "" {
			args = append(args, "-metadata:s:a:"+strconv.Itoa(i), "language="+l)
		}
	}
	args = append(args, "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", dst)
	if out, err := exec.Command(constants.FFmpegBinary, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg: %v\n%s", err, out)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

var audioModes = []cinemav1.RequestMode{
	cinemav1.RequestMode_REQUEST_MODE_ASAP,
	cinemav1.RequestMode_REQUEST_MODE_WAIT_FOR_QUALITY,
	cinemav1.RequestMode_REQUEST_MODE_WHEN_READY,
}

// runAudioJob downloads data as a Japanese job in mode through a real relay and torrent, with
// the seeder capped at bps when positive, and returns the API once the job ends.
func runAudioJob(t *testing.T, data []byte, mode cinemav1.RequestMode, checkAudio bool, bps int) *fakeAPI {
	t.Helper()
	seed := seedtest.Start(t, []seedtest.File{{Path: "episode.mkv", Data: data}},
		seedtest.Options{PieceLength: 64 << 10, UploadBytesPerSecond: bps})
	rl, err := relay.New([]byte(relaySecret), nil)
	if err != nil {
		t.Fatal(err)
	}
	rl.PollInterval = 10 * time.Millisecond
	t.Cleanup(rl.Close)
	fetcher := torrentFetcher(t)
	fetcher.Relay = rl

	job := torrentJob("job-1", seed, 0)
	job.Mode, job.AudioLanguage, job.CheckAudio = mode, "ja", checkAudio
	api := newFakeAPI(job)
	h := start(t, api, fetcher, 1, options{relay: rl})
	h.waitDone(t, 1)
	h.shutdown()
	return api
}

func TestWrongAudioIsDroppedFromItsStart(t *testing.T) {
	data := makeAudioMKV(t, "eng")
	for _, mode := range audioModes {
		t.Run(mode.String(), func(t *testing.T) {
			// At 1 MiB/s the whole file takes about 9 seconds, and its start about 2.
			api := runAudioJob(t, data, mode, true, 1<<20)
			api.mu.Lock()
			defer api.mu.Unlock()
			want := []cinemav1.DownloadFailureKind{cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_WRONG_AUDIO}
			if got := api.failKinds["job-1"]; !slices.Equal(got, want) {
				t.Fatalf("kinds = %v, want %v (errors %v)", got, want, api.failures["job-1"])
			}
			if got := api.downloaded["job-1"]; got > 5<<20 {
				t.Errorf("downloaded %d of %d bytes before dropping it", got, len(data))
			}
		})
	}
}

func TestMatchingOrUnknownAudioDownloads(t *testing.T) {
	cases := []struct {
		name       string
		data       []byte
		checkAudio bool
	}{
		{"dual audio", makeAudioMKV(t, "eng", "jpn"), true},
		{"untagged audio", makeAudioMKV(t, ""), true},
		{"english only with the check off", makeAudioMKV(t, "eng"), false},
	}
	for _, c := range cases {
		for _, mode := range audioModes {
			t.Run(c.name+"/"+mode.String(), func(t *testing.T) {
				api := runAudioJob(t, c.data, mode, c.checkAudio, 0)
				api.mu.Lock()
				defer api.mu.Unlock()
				if f := api.failures["job-1"]; len(f) != 0 {
					t.Fatalf("job failed: %v", f)
				}
				if api.finished["job-1"] == "" {
					t.Fatal("job did not finish")
				}
			})
		}
	}
}
