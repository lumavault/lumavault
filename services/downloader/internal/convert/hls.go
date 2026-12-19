package convert

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// AudioTrack is one audio track of a converted file and its HLS audio piece.
type AudioTrack struct {
	// StreamIndex is the track's stream index in the MP4.
	StreamIndex int
	// Language is a canonical BCP-47 tag the API accepts, or empty when unknown.
	Language string
	Label    string
	// Codec and Channels describe the HLS audio piece.
	Codec    string
	Channels int
	Default  bool
	// Path is the track's audio-only fragmented MP4.
	Path string
}

// HLS is a converted file's video-only fragmented MP4 and its audio tracks, each with its
// audio-only fragmented MP4, the pieces the player switches between over HLS.
type HLS struct {
	VideoPath string
	Tracks    []AudioTrack
}

// hls writes the HLS pieces of src, already converted to mp4, into dir: a video-only copy of
// the MP4's video and one audio copy per audio stream of src, in the MP4's track order. The
// caller holds a conversion slot.
func (c *Converter) hls(ctx context.Context, src, mp4, dir string, streams []Stream, language string, duration time.Duration) (HLS, error) {
	video, ok := firstVideo(streams)
	if !ok {
		return HLS{}, ErrNoVideo
	}
	if err := os.MkdirAll(dir, constants.JobDirPerm); err != nil {
		return HLS{}, err
	}
	out := HLS{VideoPath: filepath.Join(dir, "video"+constants.ConvertedExt)}
	codec := "h264"
	if CanCopyVideo(video) {
		codec = video.Codec
	}
	if err := runFFmpeg(ctx, c.limits, watch{duration: duration, sizeOf: out.VideoPath}, VideoCopyArgs(mp4, out.VideoPath, codec)); err != nil {
		return HLS{}, fmt.Errorf("hls video: %w", err)
	}
	for i, a := range audioOrder(streams, language) {
		// The MP4 holds its video first, then the audio in this order.
		index := i + 1
		path := filepath.Join(dir, "audio."+strconv.Itoa(index)+constants.ConvertedExt)
		w := watch{duration: duration, sizeOf: path}
		if err := runFFmpeg(ctx, c.limits, w, AudioCopyArgs(src, a, path)); err != nil {
			return HLS{}, fmt.Errorf("hls audio stream %d: %w", a.Index, err)
		}
		track := AudioTrack{
			StreamIndex: index, Language: CleanLanguage(a.Language), Label: a.Title,
			Codec: a.Codec, Channels: sourceChannels(a), Default: i == 0, Path: path,
		}
		if !slices.Contains(constants.HLSAudioCopyCodecs, a.Codec) {
			track.Codec = "aac"
			track.Channels, _ = aacSettings(a)
		}
		out.Tracks = append(out.Tracks, track)
	}
	return out, nil
}

// VideoCopyArgs returns ffmpeg arguments that copy the video of the converted MP4 src, whose
// codec is codec, to a video-only fragmented MP4 split at keyframes into fragments of at least
// 2 seconds, with no audio, subtitles, data, or chapters. It never re-encodes, since the MP4
// already holds video browsers play. It ports videoRenditionArgs in
// apps/cinema/ingest/src/ffmpeg.ts.
func VideoCopyArgs(src, dst, codec string) []string {
	args := []string{"-nostdin", "-v", "error", "-y", "-i", src, "-map", "0:v:0", "-an", "-sn", "-dn", "-map_chapters", "-1", "-c:v", "copy"}
	// Safari and Chrome only take HEVC in MP4 under the hvc1 tag.
	if codec == "hevc" {
		args = append(args, "-tag:v", "hvc1")
	}
	return append(args, "-movflags", constants.FragmentedMP4Movflags, "-min_frag_duration", constants.VideoMinFragDurationUS, "-f", "mp4", dst)
}

// AudioCopyArgs returns ffmpeg arguments that write the audio stream a of src to an audio-only
// fragmented MP4 split every few seconds. AAC is copied and anything else becomes AAC. It ports
// audioRenditionArgs in apps/cinema/ingest/src/ffmpeg.ts.
func AudioCopyArgs(src string, a Stream, dst string) []string {
	args := []string{
		"-nostdin", "-v", "error", "-y", "-i", src, "-map", "0:" + strconv.Itoa(a.Index),
		"-vn", "-sn", "-dn", "-map_chapters", "-1",
	}
	if slices.Contains(constants.HLSAudioCopyCodecs, a.Codec) {
		args = append(args, "-c:a", "copy")
	} else {
		channels, bitrate := aacSettings(a)
		args = append(args, "-c:a", "aac", "-ac", strconv.Itoa(channels), "-b:a", bitrate)
	}
	return append(args,
		"-movflags", constants.AudioFragmentedMP4Movflags, "-frag_duration", constants.AudioFragDurationUS,
		"-f", "mp4", dst,
	)
}
