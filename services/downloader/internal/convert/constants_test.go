package convert

import (
	"os"
	"regexp"
	"slices"
	"strconv"
	"testing"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

const ingestConstantsPath = "../../../../apps/cinema/ingest/src/constants.ts"

var quoted = regexp.MustCompile(`'([^']*)'`)

func readIngest(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(ingestConstantsPath)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func tsSet(t *testing.T, src, name string) []string {
	t.Helper()
	m := regexp.MustCompile(`(?s)export const ` + name + ` = new Set\(\[(.*?)\]\)`).FindStringSubmatch(src)
	if m == nil {
		t.Fatalf("%s not found in %s", name, ingestConstantsPath)
	}
	var out []string
	for _, q := range quoted.FindAllStringSubmatch(m[1], -1) {
		out = append(out, q[1])
	}
	return out
}

func tsValue(t *testing.T, src, name string) string {
	t.Helper()
	m := regexp.MustCompile(`export const ` + name + ` =\s*'?([^'\n]*)'?`).FindStringSubmatch(src)
	if m == nil {
		t.Fatalf("%s not found in %s", name, ingestConstantsPath)
	}
	return m[1]
}

func TestConversionConstantsMatchIngest(t *testing.T) {
	src := readIngest(t)
	sets := map[string][]string{
		"BROWSER_VIDEO_CODECS":       constants.BrowserVideoCodecs,
		"BROWSER_H264_PIXEL_FORMATS": constants.BrowserH264PixelFormats,
		"BROWSER_AUDIO_CODECS":       constants.BrowserAudioCodecs,
		"HLS_AUDIO_COPY_CODECS":      constants.HLSAudioCopyCodecs,
		"TEXT_SUBTITLE_CODECS":       constants.TextSubtitleCodecs,
		"SUBTITLE_EXTENSIONS":        constants.SubtitleExtensions,
	}
	for name, want := range sets {
		if got := tsSet(t, src, name); !slices.Equal(got, want) {
			t.Errorf("%s: ingest %v, downloader %v", name, got, want)
		}
	}
	values := map[string]string{
		"H264_PRESET":                   constants.H264Preset,
		"H264_CRF":                      constants.H264CRF,
		"H264_KEYFRAME_EXPR":            constants.H264KeyframeExpr,
		"VIDEO_MIN_FRAG_DURATION_US":    constants.VideoMinFragDurationUS,
		"AAC_STEREO_BITRATE":            constants.AACStereoBitrate,
		"AAC_SURROUND_BITRATE":          constants.AACSurroundBitrate,
		"AAC_MAX_CHANNELS":              strconv.Itoa(constants.AACMaxChannels),
		"FRAGMENTED_MP4_MOVFLAGS":       constants.FragmentedMP4Movflags,
		"AUDIO_FRAGMENTED_MP4_MOVFLAGS": constants.AudioFragmentedMP4Movflags,
		"AUDIO_FRAG_DURATION_US":        constants.AudioFragDurationUS,
	}
	for name, want := range values {
		if got := tsValue(t, src, name); got != want {
			t.Errorf("%s: ingest %q, downloader %q", name, got, want)
		}
	}
}
