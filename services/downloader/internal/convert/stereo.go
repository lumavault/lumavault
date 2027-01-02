package convert

import (
	"context"
	"fmt"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// StereoFallback writes the stereo fallback of src, a stored audio-only fragmented MP4, to dst: the
// same sound as two-channel AAC, at the same times. It waits for a light conversion slot behind
// everything else, and its ffmpeg run gives way to everything else on the machine.
func (c *Converter) StereoFallback(ctx context.Context, src, dst string) error {
	streams, duration, err := probe(ctx, c.limits, src)
	if err != nil {
		return err
	}
	audio := audioOrder(streams, "")
	if len(audio) == 0 {
		return ErrNoAudio
	}
	if err := c.light.acquire(WithPriority(ctx, PriorityStereo)); err != nil {
		return err
	}
	defer c.light.release()
	w := watch{duration: duration, sizeOf: dst, background: true}
	if err := runFFmpeg(ctx, c.limits, w, stereoFallbackArgs(src, audio[0], dst)); err != nil {
		return fmt.Errorf("stereo fallback: %w", err)
	}
	return nil
}

// stereoFallbackArgs returns ffmpeg arguments that write the audio stream a of src to dst as its
// stereo fallback.
func stereoFallbackArgs(src string, a Stream, dst string) []string {
	args := audioArgs(src, a, dst, "-af", constants.StereoDownmix, "-c:a", constants.EncodedAudioCodec, "-b:a", constants.AACStereoBitrate)
	// ffmpeg starts every input at zero, which would drop the delay of a track that starts later than
	// its video.
	return append([]string{"-copyts"}, args...)
}
