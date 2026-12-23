// Package convert turns a downloaded video into its HLS pieces, a video-only fragmented MP4 and
// one audio-only fragmented MP4 per track. It ports the ingest conversion rule from
// apps/cinema/ingest/src/ffmpeg.ts, copying video that browsers already play and re-encoding
// the rest to H.264.
package convert

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/gpu"
)

// ErrNoVideo marks a file with no video stream to convert.
var ErrNoVideo = errors.New("file has no video stream")

// ErrNoAudio marks a file with no audio track. The API refuses such a file, so it fails before
// any ffmpeg run.
var ErrNoAudio = errors.New("file has no audio track")

// Stream is one probed stream, with the fields the conversion rule needs.
type Stream struct {
	Index           int
	Type            string
	Codec           string
	PixelFormat     string
	Channels        int
	AttachedPicture bool
	// Language is the stream's language tag as the file gives it, lowercase, or empty.
	Language string
	// Title is the stream's title tag. For subtitles it also names CC, Audio Description,
	// and Commentary tracks that the file marks only by their flags.
	Title   string
	Default bool
	Forced  bool
	// Comment marks a commentary track by its flag.
	Comment bool
	// DolbyVisionProfile is zero for video without Dolby Vision.
	DolbyVisionProfile int
}

// Converter runs ffmpeg with a cap on conversions at once. Conversions that copy the video wait
// in the light lane and those that encode it in the heavy lane, so a copy never waits for the slot
// of an encode, which can take hours. Every job, whatever its source, shares one Converter.
type Converter struct {
	limits limits
	light  lane
	heavy  lane

	// gpu says which GPU features the copies may use, none unless WithGPU sets them.
	gpuMu sync.Mutex
	gpu   gpu.Support
	log   *slog.Logger
}

// New returns a Converter that runs at most light conversions that copy the video at once,
// beside at most one that encodes it.
func New(light int) *Converter {
	return &Converter{limits: defaultLimits, light: lane{size: light}, heavy: lane{size: constants.HeavyConversions}}
}

// CheckTools reports an error when ffmpeg or ffprobe is not on PATH.
func CheckTools() error {
	for _, bin := range []string{constants.FFmpegBinary, constants.FFprobeBinary} {
		if _, err := exec.LookPath(bin); err != nil {
			return fmt.Errorf("%s not found on PATH: %w", bin, err)
		}
	}
	return nil
}

// Convert probes src, waits for a free slot in the lane its video needs and, holding it, writes
// the HLS pieces of src to dir: its video, encoded only when browsers cannot play it, and its
// audio tracks, the one in language, an ISO 639-1 code or empty, first.
func (c *Converter) Convert(ctx context.Context, src, dir, language string) (HLS, error) {
	streams, duration, err := probe(ctx, c.limits, src)
	if err != nil {
		return HLS{}, err
	}
	video, ok := firstVideo(streams)
	if !ok {
		return HLS{}, ErrNoVideo
	}
	audio := audioOrder(streams, language)
	if len(audio) == 0 {
		return HLS{}, ErrNoAudio
	}
	l := c.laneFor(video)
	if err := l.acquire(ctx); err != nil {
		return HLS{}, err
	}
	defer l.release()
	EnterStage(ctx, StageEncoding)
	if err := os.MkdirAll(dir, constants.JobDirPerm); err != nil {
		return HLS{}, err
	}
	out := HLS{VideoPath: filepath.Join(dir, "video"+constants.ConvertedExt), DolbyVisionProfile: video.DolbyVisionProfile}
	w := watch{duration: duration, sizeOf: out.VideoPath}
	report := progressFrom(ctx)
	if report != nil && duration > 0 {
		w.report = func(done time.Duration) { report(done, duration) }
	}
	err = runFFmpeg(ctx, c.limits, w, videoPieceArgs(src, video, out.VideoPath))
	if w.report != nil {
		report(0, 0)
	}
	if err != nil {
		return HLS{}, fmt.Errorf("hls video: %w", err)
	}
	EnterStage(ctx, StageFinishing)
	out.Tracks, err = c.audioTracks(ctx, src, dir, audio, duration)
	if err != nil {
		return HLS{}, err
	}
	return out, nil
}

// Probe reads a media file's streams with ffprobe.
func Probe(ctx context.Context, path string) ([]Stream, error) {
	streams, _, err := probe(ctx, defaultLimits, path)
	return streams, err
}

// probe reads a media file's streams with ffprobe, and its duration, which is zero when the
// file does not give one.
func probe(ctx context.Context, lim limits, path string) ([]Stream, time.Duration, error) {
	var out strings.Builder
	args := []string{"-v", "error", "-print_format", "json", "-show_format", "-show_streams", path}
	if err := runProbe(ctx, lim, args, &out); err != nil {
		return nil, 0, err
	}
	streams, err := ParseStreams([]byte(out.String()))
	if err != nil {
		return nil, 0, err
	}
	return streams, parseDuration([]byte(out.String())), nil
}

// ParseStreams reads the streams of ffprobe's JSON output, so a caller that runs ffprobe
// itself gets the same stream rules.
func ParseStreams(raw []byte) ([]Stream, error) {
	var parsed struct {
		Streams []struct {
			Index       int               `json:"index"`
			CodecType   string            `json:"codec_type"`
			CodecName   string            `json:"codec_name"`
			PixFmt      string            `json:"pix_fmt"`
			Channels    int               `json:"channels"`
			Tags        map[string]string `json:"tags"`
			Disposition map[string]int    `json:"disposition"`
			SideData    []struct {
				DolbyVisionProfile int `json:"dv_profile"`
			} `json:"side_data_list"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("read ffprobe output: %w", err)
	}
	streams := make([]Stream, len(parsed.Streams))
	for i, s := range parsed.Streams {
		tags := make(map[string]string, len(s.Tags))
		for k, v := range s.Tags {
			tags[strings.ToLower(k)] = strings.TrimSpace(v)
		}
		title := tags["title"]
		if s.CodecType == "subtitle" {
			title = subtitleTitle(title, s.Disposition)
		}
		streams[i] = Stream{
			Index:           s.Index,
			Type:            s.CodecType,
			Codec:           s.CodecName,
			PixelFormat:     s.PixFmt,
			Channels:        s.Channels,
			AttachedPicture: s.Disposition["attached_pic"] == 1,
			Language:        strings.ToLower(tags["language"]),
			Title:           title,
			Default:         s.Disposition["default"] == 1,
			Forced:          s.Disposition["forced"] == 1,
			Comment:         s.Disposition["comment"] == 1,
		}
		for _, d := range s.SideData {
			streams[i].DolbyVisionProfile = max(streams[i].DolbyVisionProfile, d.DolbyVisionProfile)
		}
	}
	return streams, nil
}

// CanCopyVideo reports whether a video stream plays in browsers when copied into MP4 as-is.
func CanCopyVideo(s Stream) bool {
	if !slices.Contains(constants.BrowserVideoCodecs, s.Codec) {
		return false
	}
	return s.Codec != "h264" || slices.Contains(constants.BrowserH264PixelFormats, s.PixelFormat)
}

// firstVideo finds the first video stream that is not cover art.
func firstVideo(streams []Stream) (Stream, bool) {
	i := slices.IndexFunc(streams, func(s Stream) bool { return s.Type == "video" && !s.AttachedPicture })
	if i < 0 {
		return Stream{}, false
	}
	return streams[i], true
}

// audioOrder lists the audio streams in the order players see them: the first one in language,
// when there is one, goes first.
func audioOrder(streams []Stream, language string) []Stream {
	var audio []Stream
	for _, s := range streams {
		if s.Type == "audio" {
			audio = append(audio, s)
		}
	}
	if i := slices.IndexFunc(audio, func(s Stream) bool { return SameLanguage(s.Language, language) }); i > 0 {
		preferred := audio[i]
		audio = slices.Insert(slices.Delete(audio, i, i+1), 0, preferred)
	}
	return audio
}

// aacSettings is the channel count and bitrate an audio stream re-encoded to AAC gets.
func aacSettings(a Stream) (channels int, bitrate string) {
	channels = min(sourceChannels(a), constants.AACMaxChannels)
	if channels > 2 {
		return channels, constants.AACSurroundBitrate
	}
	return channels, constants.AACStereoBitrate
}

// sourceChannels is an audio stream's channel count, or the default when ffprobe gives none.
func sourceChannels(a Stream) int {
	if a.Channels <= 0 {
		return constants.DefaultAudioChannels
	}
	return a.Channels
}

// run runs a tool, killing it when ctx ends, and explains a failure with its error output.
func run(ctx context.Context, bin string, args []string, stdout io.Writer) error {
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.WaitDelay = constants.FFmpegWaitDelay
	if stdout != nil {
		cmd.Stdout = stdout
	}
	stderr := &tail{max: constants.FFmpegStderrTailBytes}
	cmd.Stderr = stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		out := strings.TrimSpace(string(stderr.buf))
		if errno := diskError(out); errno != 0 {
			return fmt.Errorf("%s failed: %w (%w): %s", bin, err, errno, out)
		}
		return fmt.Errorf("%s failed: %w: %s", bin, err, out)
	}
	return nil
}

// diskError finds a full disk or quota in a tool's error output, so the worker retries it rather
// than blaming the release. A child process reports it only as text, which is the OS message
// Go also uses for the errno, apart from case.
func diskError(out string) syscall.Errno {
	out = strings.ToLower(out)
	for _, errno := range []syscall.Errno{syscall.ENOSPC, syscall.EDQUOT} {
		if strings.Contains(out, errno.Error()) {
			return errno
		}
	}
	return 0
}

// tail keeps the last max bytes written to it.
type tail struct {
	max int
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	if over := len(t.buf) - t.max; over > 0 {
		t.buf = t.buf[over:]
	}
	return len(p), nil
}
