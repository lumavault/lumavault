package convert

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

// ErrNoDuration marks a converted file whose duration ffprobe cannot read.
var ErrNoDuration = errors.New("file has no duration")

// Quality is what a converted file holds: its video frame, codec, and length, and the size of
// its video and main audio together, what one viewer streams.
type Quality struct {
	Width     int
	Height    int
	Codec     string
	Duration  time.Duration
	SizeBytes int64
}

// Quality probes a converted file's video piece, and adds up the sizes of that piece and the
// default track's audio piece.
func (c *Converter) Quality(ctx context.Context, file HLS) (Quality, error) {
	paths := []string{file.VideoPath}
	for _, t := range file.Tracks {
		if t.Default {
			paths = append(paths, t.Path)
		}
	}
	var size int64
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil {
			return Quality{}, err
		}
		size += info.Size()
	}
	var out strings.Builder
	args := []string{"-v", "error", "-print_format", "json", "-show_format", "-show_streams", file.VideoPath}
	// ffprobe reads every fragment to find the length, a disk seek each, so a long movie needs
	// more than the flat cap.
	lim := c.limits
	lim.probe = watch{sizeOf: file.VideoPath}.endDeadline(lim)
	if err := runProbe(ctx, lim, args, &out); err != nil {
		return Quality{}, err
	}
	q, err := parseQuality([]byte(out.String()))
	if err != nil {
		return Quality{}, err
	}
	q.SizeBytes = size
	return q, nil
}

func parseQuality(raw []byte) (Quality, error) {
	var parsed struct {
		Format struct {
			Duration string `json:"duration"`
		} `json:"format"`
		Streams []struct {
			CodecType   string         `json:"codec_type"`
			CodecName   string         `json:"codec_name"`
			Width       int            `json:"width"`
			Height      int            `json:"height"`
			Disposition map[string]int `json:"disposition"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return Quality{}, fmt.Errorf("read ffprobe output: %w", err)
	}
	var q Quality
	found := false
	for _, s := range parsed.Streams {
		if s.CodecType == "video" && s.Disposition["attached_pic"] != 1 {
			q.Width, q.Height, q.Codec = s.Width, s.Height, strings.ToLower(s.CodecName)
			found = true
			break
		}
	}
	if !found {
		return Quality{}, ErrNoVideo
	}
	if q.Duration = seconds(parsed.Format.Duration); q.Duration == 0 {
		return Quality{}, ErrNoDuration
	}
	return q, nil
}

// parseDuration reads the format duration of ffprobe's JSON output, or zero when it has none.
func parseDuration(raw []byte) time.Duration {
	var parsed struct {
		Format struct {
			Duration string `json:"duration"`
		} `json:"format"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return 0
	}
	return seconds(parsed.Format.Duration)
}

// seconds reads ffprobe's decimal seconds, or zero when they are missing or not positive.
func seconds(raw string) time.Duration {
	sec, err := strconv.ParseFloat(raw, 64)
	if err != nil || sec <= 0 {
		return 0
	}
	return time.Duration(sec * float64(time.Second))
}
