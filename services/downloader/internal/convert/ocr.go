package convert

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// CheckOCRTools reports an error when a tool that reads picture subtitles is not on PATH.
// Without them picture subtitles are left out, but the downloader still works.
func CheckOCRTools() error {
	for _, bin := range []string{constants.MKVExtractBinary, constants.SubtileOCRBinary} {
		if _, err := exec.LookPath(bin); err != nil {
			return fmt.Errorf("%s not found on PATH: %w", bin, err)
		}
	}
	return nil
}

// IsOCRSubtitle reports whether a stream is a picture subtitle that OCR can read as text.
func IsOCRSubtitle(s Stream) bool {
	return s.Type == "subtitle" && slices.Contains(constants.OCRSubtitleCodecs, s.Codec)
}

// ocrStreams picks the English picture subtitles, the ones OCR can read.
func ocrStreams(streams []Stream) []Stream {
	var picked []Stream
	for _, s := range streams {
		if IsOCRSubtitle(s) && SameLanguage(s.Language, constants.OCRLanguage) {
			picked = append(picked, s)
		}
	}
	return picked
}

// readPictures reads each picture stream of src into its subtitle's path as WebVTT, reporting
// which worked. OCR keeps every core busy, so it waits for a conversion slot. It takes a light
// one, so a title whose video was copied never waits behind an encode for its subtitles.
func (c *Converter) readPictures(ctx context.Context, src string, streams []Stream, subs []Subtitle) ([]bool, error) {
	done := make([]bool, len(streams))
	if err := c.light.acquire(ctx); err != nil {
		return done, fmt.Errorf("subtitle ocr: %w", err)
	}
	defer c.light.release()
	var errs []error
	for i, s := range streams {
		if err := c.readPicture(ctx, src, s, subs[i]); err != nil {
			// Formatted with %v, not %w: a slow or broken track drops only itself and must never
			// read as a stalled machine, which would send the whole job back to the queue.
			errs = append(errs, fmt.Errorf("subtitle 0:%d ocr: %v", s.Index, err))
			continue
		}
		done[i] = true
	}
	return done, errors.Join(errs...)
}

// readPicture reads one picture stream of src as text and writes it to sub's path as WebVTT,
// within the OCR time cap.
func (c *Converter) readPicture(ctx context.Context, src string, s Stream, sub Subtitle) error {
	ctx, cancel := context.WithTimeoutCause(ctx, c.limits.ocr, fmt.Errorf("ocr ran past its %s cap", c.limits.ocr))
	defer cancel()
	tmp, err := os.MkdirTemp(filepath.Dir(sub.Path), "ocr-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)

	input, err := c.extractPictures(ctx, src, s, tmp)
	if err != nil {
		return err
	}
	srt := filepath.Join(tmp, "track.srt")
	if err := run(ctx, constants.SubtileOCRBinary, []string{"-l", constants.TesseractLanguage, "-o", srt, input}, nil); err != nil {
		return err
	}
	if info, err := os.Stat(srt); err != nil || info.Size() == 0 {
		return errors.New("ocr found no text")
	}
	return c.writeVTT(ctx, srt, []string{"0:s:0"}, []Subtitle{sub}, nil)
}

// extractPictures writes one picture stream of src into tmp in the form subtile-ocr reads, and
// returns the file to give it. A Blu-ray track is copied out as a raw sup file. A DVD track
// becomes an idx and sub pair, which only mkvextract writes, so the track is first copied alone
// into a Matroska file.
func (c *Converter) extractPictures(ctx context.Context, src string, s Stream, tmp string) (string, error) {
	var out, format string
	switch s.Codec {
	case constants.PGSSubtitleCodec:
		out, format = filepath.Join(tmp, "track.sup"), "sup"
	case constants.DVDSubtitleCodec:
		out, format = filepath.Join(tmp, "track.mks"), "matroska"
	default:
		return "", fmt.Errorf("no ocr input for %s", s.Codec)
	}
	args := []string{"-nostdin", "-v", "error", "-y", "-i", src, "-map", "0:" + strconv.Itoa(s.Index), "-c", "copy", "-f", format, out}
	if err := runFFmpeg(ctx, c.limits, watch{sizeOf: src}, args); err != nil {
		return "", err
	}
	if s.Codec == constants.PGSSubtitleCodec {
		return out, nil
	}
	err := run(ctx, constants.MKVExtractBinary, []string{out, "tracks", "0:" + filepath.Join(tmp, "track.sub")}, nil)
	// mkvextract exits with 1 when it only printed warnings; its files are still whole.
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		err = nil
	}
	if err != nil {
		return "", err
	}
	return filepath.Join(tmp, "track.idx"), nil
}
