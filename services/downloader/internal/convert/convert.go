// Package convert turns a downloaded video into the standard file: a faststart MP4 that
// browsers play. It ports the ingest conversion rule from apps/cinema/ingest/src/ffmpeg.ts,
// copying video and audio that browsers already play and re-encoding the rest to H.264 and AAC.
package convert

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrNoVideo marks a file with no video stream to convert.
var ErrNoVideo = errors.New("file has no video stream")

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
}

// Converter runs ffmpeg with a cap on conversions at once, since re-encoding is the CPU-heavy
// step. Every job, whatever its source, shares one Converter.
type Converter struct {
	slots  chan struct{}
	limits limits

	mu sync.Mutex
	// waiting holds when each conversion still waiting for a slot started to wait.
	waiting map[*time.Time]struct{}
}

// Queue is how many conversions run and wait for a slot, and how long the one waiting longest
// has waited.
type Queue struct {
	Running    int
	Waiting    int
	OldestWait time.Duration
}

// New returns a Converter that runs at most n conversions at once.
func New(n int) *Converter {
	return &Converter{slots: make(chan struct{}, n), limits: defaultLimits, waiting: map[*time.Time]struct{}{}}
}

// Queue reads the conversion queue now.
func (c *Converter) Queue() Queue {
	c.mu.Lock()
	defer c.mu.Unlock()
	q := Queue{Running: len(c.slots), Waiting: len(c.waiting)}
	for since := range c.waiting {
		q.OldestWait = max(q.OldestWait, time.Since(*since))
	}
	return q
}

// acquire takes a conversion slot, counting the conversion as waiting while none is free.
func (c *Converter) acquire(ctx context.Context) error {
	select {
	case c.slots <- struct{}{}:
		return nil
	default:
	}
	since := time.Now()
	c.mu.Lock()
	c.waiting[&since] = struct{}{}
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.waiting, &since)
		c.mu.Unlock()
	}()
	select {
	case c.slots <- struct{}{}:
		return nil
	case <-ctx.Done():
		return context.Cause(ctx)
	}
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

// Convert waits for a free slot, then writes src to dst as the standard MP4, with the audio
// track in language, an ISO 639-1 code or empty, first.
func (c *Converter) Convert(ctx context.Context, src, dst, language string) error {
	if err := c.acquire(ctx); err != nil {
		return err
	}
	defer func() { <-c.slots }()

	streams, duration, err := probe(ctx, c.limits, src)
	if err != nil {
		return err
	}
	args, err := Args(src, dst, streams, language)
	if err != nil {
		return err
	}
	return runFFmpeg(ctx, c.limits, watch{duration: duration, sizeOf: dst}, args)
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

// Args returns ffmpeg arguments that write the first real video stream and every audio stream
// to a faststart MP4. The first audio stream in language, when there is one, goes first, since
// that is the track browsers play. Fonts and cover art are left out, and Subtitles writes
// subtitles apart.
func Args(src, dst string, streams []Stream, language string) ([]string, error) {
	vi := slices.IndexFunc(streams, func(s Stream) bool { return s.Type == "video" && !s.AttachedPicture })
	if vi < 0 {
		return nil, ErrNoVideo
	}
	video := streams[vi]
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

	args := []string{"-nostdin", "-v", "error", "-y", "-i", src, "-map", "0:" + strconv.Itoa(video.Index)}
	for _, a := range audio {
		args = append(args, "-map", "0:"+strconv.Itoa(a.Index))
	}
	args = append(args, "-map_chapters", "0", "-sn", "-dn")

	if CanCopyVideo(video) {
		args = append(args, "-c:v", "copy")
		// Safari and Chrome only take HEVC in MP4 under the hvc1 tag.
		if video.Codec == "hevc" {
			args = append(args, "-tag:v", "hvc1")
		}
	} else {
		args = append(args, "-c:v", "libx264", "-preset", constants.H264Preset, "-crf", constants.H264CRF, "-pix_fmt", "yuv420p")
	}

	for i, a := range audio {
		n := strconv.Itoa(i)
		if slices.Contains(constants.BrowserAudioCodecs, a.Codec) {
			args = append(args, "-c:a:"+n, "copy")
			continue
		}
		channels := a.Channels
		if channels == 0 {
			channels = constants.DefaultAudioChannels
		}
		channels = min(channels, constants.AACMaxChannels)
		bitrate := constants.AACStereoBitrate
		if channels > 2 {
			bitrate = constants.AACSurroundBitrate
		}
		args = append(args, "-c:a:"+n, "aac", "-ac:a:"+n, strconv.Itoa(channels), "-b:a:"+n, bitrate)
	}
	// Browsers play the first audio track, so make sure it alone is marked default.
	for i := range audio {
		disposition := "0"
		if i == 0 {
			disposition = "default"
		}
		args = append(args, "-disposition:a:"+strconv.Itoa(i), disposition)
	}
	return append(args, "-movflags", "+faststart", "-f", "mp4", dst), nil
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
