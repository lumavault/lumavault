package worker

import (
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

func TestMatchPreset(t *testing.T) {
	const gib = 1 << 30
	for _, tc := range []struct {
		name string
		q    convert.Quality
		want cinemav1.QualityPreset
	}{
		{"widescreen 4K encode", convert.Quality{Width: 3840, Height: 1600, Duration: 2 * time.Hour, SizeBytes: 20 * gib}, cinemav1.QualityPreset_QUALITY_PRESET_4K},
		{"4K remux", convert.Quality{Width: 3840, Height: 2160, Duration: 2 * time.Hour, SizeBytes: 50 * gib}, cinemav1.QualityPreset_QUALITY_PRESET_4K_REMUX},
		{"widescreen 1080p", convert.Quality{Width: 1920, Height: 800}, cinemav1.QualityPreset_QUALITY_PRESET_1080P},
		{"4:3 1080p", convert.Quality{Width: 1440, Height: 1080}, cinemav1.QualityPreset_QUALITY_PRESET_1080P},
		{"widescreen 720p", convert.Quality{Width: 1280, Height: 536}, cinemav1.QualityPreset_QUALITY_PRESET_720P},
		{"DVD", convert.Quality{Width: 720, Height: 480}, cinemav1.QualityPreset_QUALITY_PRESET_PLAY_NOW},
	} {
		if got := matchPreset(tc.q); got != tc.want {
			t.Errorf("%s: matchPreset = %s, want %s", tc.name, got, tc.want)
		}
	}
}

func TestCheckUpgrade(t *testing.T) {
	hour := uint64(time.Hour.Milliseconds())
	base := &cinemav1.UpgradeBaseline{Preset: cinemav1.QualityPreset_QUALITY_PRESET_1080P, DurationMs: 2 * hour}
	at := func(preset cinemav1.QualityPreset, d time.Duration) *cinemav1.StoredQuality {
		return &cinemav1.StoredQuality{MatchedPreset: preset, DurationMs: uint64(d.Milliseconds())}
	}
	k4 := cinemav1.QualityPreset_QUALITY_PRESET_4K
	for _, tc := range []struct {
		name string
		base *cinemav1.UpgradeBaseline
		got  *cinemav1.StoredQuality
		want error
	}{
		{"higher preset, same length", base, at(k4, 2*time.Hour+time.Minute), nil},
		{"same preset", base, at(cinemav1.QualityPreset_QUALITY_PRESET_1080P, 2*time.Hour), errNotHigherPreset},
		{"lower preset", base, at(cinemav1.QualityPreset_QUALITY_PRESET_720P, 2*time.Hour), errNotHigherPreset},
		{"5 minutes longer", base, at(k4, 2*time.Hour+5*time.Minute), errDurationOff},
		// 2% of 30 minutes is 36 seconds, smaller than 2 minutes.
		{"short title over 2%", &cinemav1.UpgradeBaseline{Preset: base.Preset, DurationMs: hour / 2}, at(k4, 31*time.Minute), errDurationOff},
		{"stored duration unknown", &cinemav1.UpgradeBaseline{Preset: base.Preset}, at(k4, 3*time.Hour), nil},
	} {
		if err := checkUpgrade(tc.base, tc.got); !errors.Is(err, tc.want) {
			t.Errorf("%s: err = %v, want %v", tc.name, err, tc.want)
		}
	}
}

// qualityConverter copies the source and reports every file as q.
type qualityConverter struct {
	copyConverter
	q convert.Quality
}

func (c qualityConverter) Quality(context.Context, convert.HLS) (convert.Quality, error) {
	return c.q, nil
}

func TestFinishCarriesProbedQuality(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	h := start(t, api, localFetcher{path}, 1)
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := &cinemav1.StoredQuality{
		Height:        800,
		VideoCodec:    cinemav1.VideoCodec_VIDEO_CODEC_H264,
		DurationMs:    uint64((2 * time.Hour).Milliseconds()),
		MatchedPreset: cinemav1.QualityPreset_QUALITY_PRESET_1080P,
	}
	if got := api.quality["job-1"]; !proto.Equal(got, want) {
		t.Errorf("finish quality = %v, want %v", got, want)
	}
}

func TestConverted4KSamplesKeepTheirTier(t *testing.T) {
	if err := convert.CheckTools(); err != nil {
		t.Skip(err)
	}
	for _, tc := range []struct {
		name, video string
		want        cinemav1.QualityPreset
	}{
		// Noise keeps the first far above 15 GiB an hour, and a flat picture the second far below.
		{"Remux", "testsrc=duration=1:size=3840x2160:rate=5,noise=alls=60:allf=t", cinemav1.QualityPreset_QUALITY_PRESET_4K_REMUX},
		{"WEB", "color=duration=1:size=3840x2160:rate=5", cinemav1.QualityPreset_QUALITY_PRESET_4K},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := filepath.Join(t.TempDir(), tc.name+".mkv")
			if out, err := exec.Command(constants.FFmpegBinary, "-nostdin", "-v", "error", "-f", "lavfi", "-i", tc.video,
				"-f", "lavfi", "-i", "sine=duration=1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "ac3", src).CombinedOutput(); err != nil {
				t.Fatalf("make sample: %v: %s", err, out)
			}
			api := newFakeAPI(task("job-1", "https://example.com/movie.mkv"))
			h := start(t, api, localFetcher{src}, 1, options{converter: convert.New(1)})
			h.waitDone(t, 1)
			h.shutdown()
			api.mu.Lock()
			defer api.mu.Unlock()

			finish := api.finishes["job-1"]
			if got := finish.GetQuality().GetMatchedPreset(); got != tc.want {
				t.Errorf("preset = %s, want %s (failures %v)", got, tc.want, api.failures["job-1"])
			}
			if finish.GetObjectId() != "" || finish.GetFilename() != tc.name+".mp4" {
				t.Errorf("finished with MP4 %q named %q, want no MP4 and %s.mp4", finish.GetObjectId(), finish.GetFilename(), tc.name)
			}
			// The video piece, the AC-3 piece, and its AAC fallback.
			if n := len(api.manifests["job-1"]); n != 3 {
				t.Errorf("uploaded %d files, want 3", n)
			}
		})
	}
}

func TestUpgradeThatIsNotBetterFailsWithoutUpload(t *testing.T) {
	stored := &cinemav1.UpgradeBaseline{
		Preset:     cinemav1.QualityPreset_QUALITY_PRESET_1080P,
		DurationMs: uint64((2 * time.Hour).Milliseconds()),
	}
	uhd := convert.Quality{Width: 3840, Height: 1600, Codec: "hevc", SizeBytes: 20 << 30}
	for _, tc := range []struct {
		name string
		q    convert.Quality
		want string
	}{
		{"at the stored preset", copyQuality, errNotHigherPreset.Error()},
		{"5 minutes longer", func() convert.Quality { q := uhd; q.Duration = 2*time.Hour + 5*time.Minute; return q }(), errDurationOff.Error()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path, _ := localFile(t, 1024)
			up := task("job-1", "https://example.com/movie.mp4")
			up.Upgrade = stored
			api := newFakeAPI(up)
			h := start(t, api, localFetcher{path}, 1, options{converter: qualityConverter{q: tc.q}})
			h.waitDone(t, 1)
			h.shutdown()
			api.mu.Lock()
			defer api.mu.Unlock()

			if fails := api.failures["job-1"]; len(fails) != 1 || !strings.Contains(fails[0], tc.want) {
				t.Errorf("failures = %q, want one containing %q", fails, tc.want)
			}
			if _, ok := api.finished["job-1"]; ok {
				t.Error("job finished, want it failed")
			}
			if puts := h.gateway.Puts(); puts != 0 {
				t.Errorf("uploaded %d chunks, want none", puts)
			}
			h.assertTempEmpty(t)
		})
	}
}

func TestBetterUpgradeFinishes(t *testing.T) {
	path, _ := localFile(t, 1024)
	up := task("job-1", "https://example.com/movie.mp4")
	up.Upgrade = &cinemav1.UpgradeBaseline{
		Preset:     cinemav1.QualityPreset_QUALITY_PRESET_1080P,
		DurationMs: uint64((2 * time.Hour).Milliseconds()),
	}
	api := newFakeAPI(up)
	q := convert.Quality{Width: 3840, Height: 2160, Codec: "hevc", Duration: 2*time.Hour + 30*time.Second, SizeBytes: 20 << 30}
	h := start(t, api, localFetcher{path}, 1, options{converter: qualityConverter{q: q}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if got := api.quality["job-1"].GetMatchedPreset(); got != cinemav1.QualityPreset_QUALITY_PRESET_4K {
		t.Errorf("finished at %s, want 4K", got)
	}
}
