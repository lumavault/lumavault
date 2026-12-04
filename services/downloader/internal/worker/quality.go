package worker

import (
	"errors"
	"fmt"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

var (
	// errNotHigherPreset fails an upgrade candidate that does not climb above the stored copy.
	errNotHigherPreset = errors.New("upgrade is not a higher preset than the stored copy")
	// errDurationOff fails an upgrade candidate that is likely another cut of the title.
	errDurationOff = errors.New("upgrade duration differs from the stored copy")
)

var videoCodecs = map[string]cinemav1.VideoCodec{
	"h264": cinemav1.VideoCodec_VIDEO_CODEC_H264,
	"hevc": cinemav1.VideoCodec_VIDEO_CODEC_HEVC,
	"av1":  cinemav1.VideoCodec_VIDEO_CODEC_AV1,
}

// storedQuality turns a probed file into the quality reported on finish.
func storedQuality(q convert.Quality) *cinemav1.StoredQuality {
	return &cinemav1.StoredQuality{
		Height:        uint32(q.Height),
		VideoCodec:    videoCodecs[q.Codec],
		DurationMs:    uint64(q.Duration.Milliseconds()),
		MatchedPreset: matchPreset(q),
	}
}

// matchPreset is the highest preset a probed file meets, Play now when below 720p.
func matchPreset(q convert.Quality) cinemav1.QualityPreset {
	switch {
	case q.Width >= constants.Preset4KMinWidth || q.Height >= constants.Preset4KMinHeight:
		if gibPerHour(q) >= constants.RemuxMinGiBPerHour {
			return cinemav1.QualityPreset_QUALITY_PRESET_4K_REMUX
		}
		return cinemav1.QualityPreset_QUALITY_PRESET_4K
	case q.Width >= constants.Preset1080pMinWidth || q.Height >= constants.Preset1080pMinHeight:
		return cinemav1.QualityPreset_QUALITY_PRESET_1080P
	case q.Width >= constants.Preset720pMinWidth || q.Height >= constants.Preset720pMinHeight:
		return cinemav1.QualityPreset_QUALITY_PRESET_720P
	default:
		return cinemav1.QualityPreset_QUALITY_PRESET_PLAY_NOW
	}
}

func gibPerHour(q convert.Quality) float64 {
	if q.Duration <= 0 {
		return 0
	}
	return float64(q.SizeBytes) / (1 << 30) / q.Duration.Hours()
}

// checkUpgrade returns an error when an upgrade's copy should not replace the stored one: it
// is not a higher preset, or its duration is off by more than the smaller of 2% and 2 minutes.
// A stored duration of 0 skips the duration check.
func checkUpgrade(base *cinemav1.UpgradeBaseline, got *cinemav1.StoredQuality) error {
	// Presets are numbered best first, so a higher preset has a smaller number.
	if got.GetMatchedPreset() >= base.GetPreset() {
		return fmt.Errorf("%w: %s, stored %s", errNotHigherPreset, got.GetMatchedPreset(), base.GetPreset())
	}
	if base.GetDurationMs() == 0 {
		return nil
	}
	stored := time.Duration(base.GetDurationMs()) * time.Millisecond
	probed := time.Duration(got.GetDurationMs()) * time.Millisecond
	tolerance := min(stored*constants.UpgradeDurationTolerancePercent/100, constants.UpgradeDurationToleranceMax)
	if diff := (probed - stored).Abs(); diff > tolerance {
		return fmt.Errorf("%w: %s, stored %s", errDurationOff, probed.Round(time.Second), stored.Round(time.Second))
	}
	return nil
}
