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

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrNoDuration marks a converted file whose duration ffprobe cannot read.
var ErrNoDuration = errors.New("file has no duration")

// Quality is what a converted file holds: its video frame, codec, length, and size.
type Quality struct {
	Width     int
	Height    int
	Codec     string
	Duration  time.Duration
	SizeBytes int64
}

// Quality probes a converted file's video stream, duration, and size.
func (c *Converter) Quality(ctx context.Context, path string) (Quality, error) {
	info, err := os.Stat(path)
	if err != nil {
		return Quality{}, err
	}
	var out strings.Builder
	args := []string{"-v", "error", "-print_format", "json", "-show_format", "-show_streams", path}
	if err := run(ctx, constants.FFprobeBinary, args, &out); err != nil {
		return Quality{}, err
	}
	q, err := parseQuality([]byte(out.String()))
	if err != nil {
		return Quality{}, err
	}
	q.SizeBytes = info.Size()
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
	sec, err := strconv.ParseFloat(parsed.Format.Duration, 64)
	if err != nil || sec <= 0 {
		return Quality{}, ErrNoDuration
	}
	q.Duration = time.Duration(sec * float64(time.Second))
	return q, nil
}
