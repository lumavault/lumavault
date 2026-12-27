package convert

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// AudioTrack is one audio track of a converted file and its HLS audio piece.
type AudioTrack struct {
	// StreamIndex is the track's number among the file's streams, where the video is 0.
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
	// FallbackPath is the track's AAC copy for players that cannot decode Codec, or empty when
	// the piece is AAC already.
	FallbackPath string
}

// HLS is a converted file's video-only fragmented MP4 and its audio tracks, each with its
// audio-only fragmented MP4, the pieces the player switches between over HLS.
type HLS struct {
	VideoPath string
	Tracks    []AudioTrack
	// DolbyVisionProfile is the source's, zero without Dolby Vision. The video piece says so only
	// for profile 5, and leaves the Dolby Vision header out for the others.
	DolbyVisionProfile int
}

// audioPiece is how one audio stream of the source becomes an HLS audio piece.
type audioPiece struct {
	stream Stream
	// index is the piece's place among the file's streams, where the video is 0. A dropped
	// stream leaves a gap.
	index int
	// codec is the piece's codec, and encoder the ffmpeg encoder that writes it, or empty when
	// the stream is copied.
	codec     string
	encoder   string
	channels  int
	bitrate   string
	fallback  bool
	isDefault bool
}

// audioPieces applies the surround rule to audio, the source's audio streams in audioOrder's
// order. AAC is copied. E-AC-3 and AC-3 are copied with an AAC fallback. TrueHD is dropped when
// its language has a copied surround companion, and otherwise becomes E-AC-3 with an AAC
// fallback, as DTS does. Anything else becomes AAC. The default piece is the first stream's, or
// its companion's when that stream is dropped.
func audioPieces(audio []Stream) []audioPiece {
	var pieces []audioPiece
	defaultIndex := 0
	for i, a := range audio {
		p := audioPiece{stream: a, index: i + 1, codec: a.Codec, channels: sourceChannels(a)}
		switch {
		case slices.Contains(constants.HLSAudioCopyCodecs, a.Codec):
		case slices.Contains(constants.HLSSurroundCopyCodecs, a.Codec):
			p.fallback = true
		case a.Codec == constants.TrueHDCodec && trueHDCompanion(audio, a) >= 0:
			if i == defaultIndex {
				defaultIndex = trueHDCompanion(audio, a)
			}
			continue
		case slices.Contains(constants.HLSSurroundEncodeCodecs, a.Codec):
			p.codec, p.encoder, p.fallback = constants.EncodedSurroundCodec, constants.EncodedSurroundCodec, true
			p.channels = min(p.channels, constants.EAC3MaxChannels)
			p.bitrate = constants.EAC3Bitrate
		default:
			p.codec, p.encoder = constants.EncodedAudioCodec, constants.EncodedAudioCodec
			p.channels, p.bitrate = aacSettings(a)
		}
		pieces = append(pieces, p)
	}
	for i := range pieces {
		pieces[i].isDefault = pieces[i].index == defaultIndex+1
	}
	return pieces
}

// trueHDCompanion finds the copied surround track that stands in for the TrueHD track t: the
// first non-commentary E-AC-3 or AC-3 track in t's language with at least 5.1 channels. Two
// tracks with no language count as the same language. It returns -1 when there is none.
func trueHDCompanion(audio []Stream, t Stream) int {
	return slices.IndexFunc(audio, func(a Stream) bool {
		return slices.Contains(constants.HLSSurroundCopyCodecs, a.Codec) && !isCommentary(a) &&
			sourceChannels(a) >= constants.TrueHDCompanionMinChannels && sameAudioLanguage(a.Language, t.Language)
	})
}

// isCommentary reports whether an audio stream is a commentary track, by its flag or its title.
func isCommentary(a Stream) bool {
	return a.Comment || commentaryTitle.MatchString(a.Title)
}

// sameAudioLanguage reports whether two audio language tags name the same language, counting
// two missing or unknown tags as the same.
func sameAudioLanguage(a, b string) bool {
	return SameLanguage(a, b) || (CleanLanguage(a) == "" && CleanLanguage(b) == "")
}

// audioTracks writes the HLS audio pieces of src into dir: for each stream of audio, the piece
// and AAC fallback the surround rule gives it. Every piece and fallback is one ffmpeg run over
// the whole source, and they report progress together. The caller holds a conversion slot.
func (c *Converter) audioTracks(ctx context.Context, src, dir string, audio []Stream, duration time.Duration) ([]AudioTrack, error) {
	pieces := audioPieces(audio)
	runs := len(pieces)
	for _, p := range pieces {
		if p.fallback {
			runs++
		}
	}
	progress := newRunsProgress(ctx, duration, runs)
	defer progress.end()
	var tracks []AudioTrack
	for _, p := range pieces {
		name := "audio." + strconv.Itoa(p.index)
		track := AudioTrack{
			StreamIndex: p.index, Language: CleanLanguage(p.stream.Language), Label: p.stream.Title,
			Codec: p.codec, Channels: p.channels, Default: p.isDefault, Path: filepath.Join(dir, name+constants.ConvertedExt),
		}
		w := watch{duration: duration, sizeOf: track.Path, report: progress.next()}
		if err := runFFmpeg(ctx, c.limits, w, audioPieceArgs(src, p, track.Path)); err != nil {
			return nil, fmt.Errorf("hls audio stream %d: %w", p.stream.Index, err)
		}
		if p.fallback {
			track.FallbackPath = filepath.Join(dir, name+".aac"+constants.ConvertedExt)
			w := watch{duration: duration, sizeOf: track.FallbackPath, report: progress.next()}
			if err := runFFmpeg(ctx, c.limits, w, aacFallbackArgs(src, p.stream, track.FallbackPath)); err != nil {
				return nil, fmt.Errorf("hls audio fallback stream %d: %w", p.stream.Index, err)
			}
		}
		tracks = append(tracks, track)
	}
	return tracks, nil
}

// videoPieceArgs returns ffmpeg arguments that write the HLS video piece of src, whose video
// stream is v, to dst: a copy when browsers play it, and otherwise one H.264 encode.
func videoPieceArgs(src string, v Stream, dst string) []string {
	switch {
	case !CanCopyVideo(v):
		return videoArgs(src, v, dst, "-c:v", "libx264", "-preset", constants.H264Preset, "-crf", constants.H264CRF,
			"-pix_fmt", "yuv420p", "-force_key_frames", constants.H264KeyframeExpr)
	case v.Codec == "hevc" && v.DolbyVisionProfile == 5:
		// Profile 5 has no HDR10 or SDR picture to fall back on, so its colours come out right only
		// under the dvh1 tag with the Dolby Vision header, which ffmpeg writes to MP4 only when
		// unofficial extensions are allowed.
		return videoArgs(src, v, dst, "-c:v", "copy", "-tag:v", "dvh1", "-strict", "unofficial")
	case v.Codec == "hevc":
		// Safari and Chrome only take HEVC in MP4 under the hvc1 tag.
		return videoArgs(src, v, dst, "-c:v", "copy", "-tag:v", "hvc1")
	default:
		return videoArgs(src, v, dst, "-c:v", "copy")
	}
}

// videoArgs returns ffmpeg arguments that write the video stream v of src, with the codec
// arguments given, to a video-only fragmented MP4 split at keyframes into fragments of at least
// 2 seconds.
func videoArgs(src string, v Stream, dst string, codec ...string) []string {
	args := []string{
		"-nostdin", "-v", "error", "-y", "-i", src, "-map", "0:" + strconv.Itoa(v.Index),
		"-an", "-sn", "-dn", "-map_chapters", "-1",
	}
	args = append(args, codec...)
	return append(args,
		"-movflags", constants.FragmentedMP4Movflags, "-min_frag_duration", constants.VideoMinFragDurationUS,
		"-f", "mp4", dst,
	)
}

// audioPieceArgs returns ffmpeg arguments that write the HLS audio piece p of src to dst.
func audioPieceArgs(src string, p audioPiece, dst string) []string {
	if p.encoder == "" {
		return audioArgs(src, p.stream, dst, "-c:a", "copy")
	}
	return audioArgs(src, p.stream, dst, "-c:a", p.encoder, "-ac", strconv.Itoa(p.channels), "-b:a", p.bitrate)
}

// aacFallbackArgs returns ffmpeg arguments that write audio stream a of src to dst as the AAC
// fallback of its piece: stereo for stereo sources and up to 5.1 for surround.
func aacFallbackArgs(src string, a Stream, dst string) []string {
	channels, bitrate := aacSettings(a)
	return audioArgs(src, a, dst, "-c:a", constants.EncodedAudioCodec, "-ac", strconv.Itoa(channels), "-b:a", bitrate)
}

// audioArgs returns ffmpeg arguments that write the audio stream a of src, with the codec
// arguments given, to an audio-only fragmented MP4 split every few seconds.
func audioArgs(src string, a Stream, dst string, codec ...string) []string {
	args := []string{
		"-nostdin", "-v", "error", "-y", "-i", src, "-map", "0:" + strconv.Itoa(a.Index),
		"-vn", "-sn", "-dn", "-map_chapters", "-1",
	}
	args = append(args, codec...)
	return append(args,
		"-movflags", constants.AudioFragmentedMP4Movflags, "-frag_duration", constants.AudioFragDurationUS,
		"-f", "mp4", dst,
	)
}
