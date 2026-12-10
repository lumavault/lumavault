package convert

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// AudioTrack is one audio stream of a converted file, with its HLS audio copy when it has one.
type AudioTrack struct {
	StreamIndex int
	// Language is a canonical BCP-47 tag the API accepts, or empty when unknown.
	Language string
	Label    string
	Codec    string
	Channels int
	Default  bool
	// Path is the track's audio-only fragmented MP4, empty when the file has one audio track.
	Path string
}

// HLS is a converted file's audio tracks and, when it has at least HLSMinAudioTracks of them,
// the video-only fragmented MP4 that plays with their audio copies.
type HLS struct {
	VideoPath string
	Tracks    []AudioTrack
}

// HLS lists the audio tracks of the converted file at path. A file with several also gets a
// video-only copy and one audio copy per track in dir, the same pieces the Cinema ingest tool
// builds, so the player can switch languages over HLS.
func (c *Converter) HLS(ctx context.Context, path, dir string) (HLS, error) {
	streams, duration, err := probe(ctx, c.limits, path)
	if err != nil {
		return HLS{}, err
	}
	var out HLS
	for _, s := range streams {
		if s.Type != "audio" {
			continue
		}
		channels := s.Channels
		if channels <= 0 {
			channels = constants.DefaultAudioChannels
		}
		out.Tracks = append(out.Tracks, AudioTrack{
			StreamIndex: s.Index,
			Language:    CleanLanguage(s.Language),
			Label:       s.Title,
			Codec:       s.Codec,
			Channels:    channels,
			Default:     s.Default,
		})
	}
	if len(out.Tracks) < constants.HLSMinAudioTracks {
		return out, nil
	}

	if err := os.MkdirAll(dir, constants.JobDirPerm); err != nil {
		return HLS{}, err
	}
	videoPath := filepath.Join(dir, "video"+constants.ConvertedExt)
	args, err := VideoCopyArgs(path, videoPath, streams)
	if err != nil {
		return HLS{}, err
	}
	if err := runFFmpeg(ctx, c.limits, watch{duration: duration, sizeOf: videoPath}, args); err != nil {
		return HLS{}, fmt.Errorf("hls video: %w", err)
	}
	out.VideoPath = videoPath
	for i := range out.Tracks {
		track := &out.Tracks[i]
		audioPath := filepath.Join(dir, "audio."+strconv.Itoa(track.StreamIndex)+constants.ConvertedExt)
		w := watch{duration: duration, sizeOf: audioPath}
		if err := runFFmpeg(ctx, c.limits, w, AudioCopyArgs(path, track.StreamIndex, audioPath)); err != nil {
			return HLS{}, fmt.Errorf("hls audio stream %d: %w", track.StreamIndex, err)
		}
		track.Path = audioPath
	}
	return out, nil
}

// VideoCopyArgs returns ffmpeg arguments that write the first real video stream of src to a
// video-only fragmented MP4, with no audio, subtitles, data, or chapters. It ports
// videoRenditionArgs in apps/cinema/ingest/src/ffmpeg.ts.
func VideoCopyArgs(src, dst string, streams []Stream) ([]string, error) {
	var video *Stream
	for i, s := range streams {
		if s.Type == "video" && !s.AttachedPicture {
			video = &streams[i]
			break
		}
	}
	if video == nil {
		return nil, ErrNoVideo
	}
	args := []string{"-nostdin", "-v", "error", "-y", "-i", src, "-map", "0:" + strconv.Itoa(video.Index), "-an", "-sn", "-dn", "-map_chapters", "-1"}
	if CanCopyVideo(*video) {
		args = append(args, "-c:v", "copy")
		// Safari and Chrome only take HEVC in MP4 under the hvc1 tag.
		if video.Codec == "hevc" {
			args = append(args, "-tag:v", "hvc1")
		}
	} else {
		args = append(args, "-c:v", "libx264", "-preset", constants.H264Preset, "-crf", constants.H264CRF, "-pix_fmt", "yuv420p")
	}
	return append(args, "-movflags", constants.FragmentedMP4Movflags, "-f", "mp4", dst), nil
}

// AudioCopyArgs returns ffmpeg arguments that copy one audio stream of src to an audio-only
// fragmented MP4 split every few seconds. It ports audioRenditionArgs in
// apps/cinema/ingest/src/ffmpeg.ts.
func AudioCopyArgs(src string, streamIndex int, dst string) []string {
	return []string{
		"-nostdin", "-v", "error", "-y", "-i", src, "-map", "0:" + strconv.Itoa(streamIndex),
		"-vn", "-sn", "-dn", "-map_chapters", "-1", "-c:a", "copy",
		"-movflags", constants.AudioFragmentedMP4Movflags, "-frag_duration", constants.AudioFragDurationUS,
		"-f", "mp4", dst,
	}
}
