package relay

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// Format is how the relay serves a Play now job's file.
type Format int

const (
	// FormatFile serves the file itself with HTTP byte ranges.
	FormatFile Format = iota + 1
	// FormatHLS serves an HLS playlist of on-demand fragmented MP4 segments.
	FormatHLS
)

// ErrUnsupportedVideo marks a candidate whose video cannot be served without re-encoding, so
// the worker fails the candidate and tries the next one.
var ErrUnsupportedVideo = errors.New("video stream requires re-encoding")

// ErrWrongAudio marks a candidate with no audio track in the job's chosen language, so the
// worker drops it without blaming the release.
var ErrWrongAudio = errors.New("no audio track in the chosen language")

// probeStream is one probed video or audio stream with the fields HLS and format decisions need.
type probeStream struct {
	index       int
	codec       string
	pixelFormat string
	channels    int
	sampleRate  int
}

// subtitleStream is one embedded text subtitle stream the relay serves as an HLS subtitle track.
type subtitleStream struct {
	index int
	// language is a canonical BCP-47 tag, or empty when unknown.
	language string
	label    string
	forced   bool
}

// probeInfo is what ffprobe reports for a Play now file once its start is on disk.
type probeInfo struct {
	formatName string
	duration   time.Duration
	video      probeStream
	// audio is the track to play: the first in the wanted language, else the file's first.
	audio *probeStream
	// audioNotFirst is true when audio is not the file's first audio track, which a browser
	// would play if served the file directly.
	audioNotFirst bool
	// wrongAudio is true when no audio track is in the wanted language, as missingAudio says.
	wrongAudio bool
	subtitles  []subtitleStream
}

// probeURL reads a media file's container and streams with ffprobe over the relay's loopback
// bridge, so any seeks fetch missing bytes player-first. It picks the audio track in language,
// an ISO 639-1 code or empty, when the file has one.
func probeURL(ctx context.Context, rawURL, language string) (probeInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, constants.RelayProbeTimeout)
	defer cancel()
	args := []string{
		"-v", "error",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		rawURL,
	}
	out, err := runTool(ctx, constants.FFprobeBinary, args, nil)
	if err != nil {
		return probeInfo{}, err
	}
	return parseProbe(out, language)
}

// CheckAudio reads the audio tracks from start, the first bytes of a media file, and returns
// ErrWrongAudio when none is in language, as missingAudio says. ffprobe reads start as a
// pipe, so it never seeks past it. Any other error means the tracks could not be read from
// the start, such as an MP4 whose track list sits at its end, and the file should pass.
func CheckAudio(ctx context.Context, start io.Reader, language string) error {
	ctx, cancel := context.WithTimeout(ctx, constants.RelayProbeTimeout)
	defer cancel()
	args := []string{"-v", "error", "-print_format", "json", "-show_streams", "pipe:0"}
	out, err := runTool(ctx, constants.FFprobeBinary, args, start)
	if err != nil {
		return err
	}
	streams, err := convert.ParseStreams(out)
	if err != nil {
		return err
	}
	if missingAudio(streams, language) {
		return fmt.Errorf("%w: wanted %s", ErrWrongAudio, language)
	}
	return nil
}

// missingAudio reports whether a file's audio tracks all name a language other than language.
// A track with no language tag, tagged und, or tagged mul for several languages could hold
// language, so it counts as a match.
// A file with no audio tracks, or a job with no language, is never missing one.
func missingAudio(streams []convert.Stream, language string) bool {
	if language == "" {
		return false
	}
	found := false
	for _, s := range streams {
		if s.Type != "audio" {
			continue
		}
		if tag := convert.CleanLanguage(s.Language); tag == "" || tag == "mul" || convert.SameLanguage(s.Language, language) {
			return false
		}
		found = true
	}
	return found
}

func parseProbe(raw []byte, language string) (probeInfo, error) {
	var parsed struct {
		Format struct {
			FormatName string `json:"format_name"`
			Duration   string `json:"duration"`
		} `json:"format"`
		Streams []struct {
			Index       int               `json:"index"`
			CodecType   string            `json:"codec_type"`
			CodecName   string            `json:"codec_name"`
			PixFmt      string            `json:"pix_fmt"`
			Channels    int               `json:"channels"`
			SampleRate  string            `json:"sample_rate"`
			Disposition map[string]int    `json:"disposition"`
			Tags        map[string]string `json:"tags"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return probeInfo{}, fmt.Errorf("read ffprobe output: %w", err)
	}
	var info probeInfo
	info.formatName = parsed.Format.FormatName
	if sec, err := strconv.ParseFloat(parsed.Format.Duration, 64); err == nil && sec > 0 {
		info.duration = time.Duration(sec * float64(time.Second))
	}
	hasVideo := false
	matched := false
	for _, s := range parsed.Streams {
		switch s.CodecType {
		case "video":
			if hasVideo || s.Disposition["attached_pic"] == 1 {
				continue
			}
			hasVideo = true
			info.video = probeStream{
				index:       s.Index,
				codec:       strings.ToLower(s.CodecName),
				pixelFormat: strings.ToLower(s.PixFmt),
			}
		case "audio":
			same := convert.SameLanguage(s.Tags["language"], language)
			if matched || (info.audio != nil && !same) {
				continue
			}
			matched = same
			info.audioNotFirst = info.audio != nil
			sr, _ := strconv.Atoi(s.SampleRate)
			info.audio = &probeStream{
				index:      s.Index,
				codec:      strings.ToLower(s.CodecName),
				channels:   s.Channels,
				sampleRate: sr,
			}
		}
	}
	streams, err := convert.ParseStreams(raw)
	if err != nil {
		return probeInfo{}, err
	}
	info.wrongAudio = missingAudio(streams, language)
	if !hasVideo {
		// The audio verdict stays readable, since a file without the chosen audio is dropped
		// as such even when its video cannot be served.
		return probeInfo{wrongAudio: info.wrongAudio}, fmt.Errorf("%w: no video stream", ErrUnsupportedVideo)
	}
	for _, s := range streams {
		if convert.IsTextSubtitle(s) {
			info.subtitles = append(info.subtitles, subtitleStream{
				index:    s.Index,
				language: convert.CleanLanguage(s.Language),
				label:    s.Title,
				forced:   s.Forced,
			})
		}
	}
	return info, nil
}

// decideFormat chooses direct serving or HLS from a probe result, failing when the video
// stream cannot be copied into browser-playable MP4.
func decideFormat(info probeInfo) (Format, error) {
	if !canRelayVideo(info.video) {
		return 0, fmt.Errorf("%w: %s (%s)", ErrUnsupportedVideo, info.video.codec, info.video.pixelFormat)
	}
	if isMP4Container(info.formatName) && !info.audioNotFirst && (info.audio == nil || slices.Contains(constants.BrowserAudioCodecs, info.audio.codec)) {
		return FormatFile, nil
	}
	return FormatHLS, nil
}

func canRelayVideo(v probeStream) bool {
	if !slices.Contains(constants.RelayVideoCodecs, v.codec) {
		return false
	}
	return v.codec != "h264" || slices.Contains(constants.BrowserH264PixelFormats, v.pixelFormat)
}

func isMP4Container(formatName string) bool {
	return slices.Contains(strings.Split(strings.ToLower(formatName), ","), "mp4")
}

// runTool runs ffmpeg or ffprobe with stdin, which may be nil, killing it when ctx ends, and
// returns stdout or a stderr tail.
func runTool(ctx context.Context, bin string, args []string, stdin io.Reader) ([]byte, error) {
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.WaitDelay = constants.FFmpegWaitDelay
	cmd.Stdin = stdin
	var stdout bytes.Buffer
	stderr := &tailBuf{max: constants.FFmpegStderrTailBytes}
	cmd.Stdout = &stdout
	cmd.Stderr = stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, context.Cause(ctx)
		}
		return nil, fmt.Errorf("%s failed: %w: %s", bin, err, strings.TrimSpace(string(stderr.buf)))
	}
	return stdout.Bytes(), nil
}

type tailBuf struct {
	max int
	buf []byte
}

func (t *tailBuf) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	if over := len(t.buf) - t.max; over > 0 {
		t.buf = t.buf[over:]
	}
	return len(p), nil
}
