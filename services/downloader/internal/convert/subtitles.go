package convert

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/text/language"
	"golang.org/x/text/language/display"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Subtitle is one text subtitle track written as WebVTT, ready to attach to a media file.
type Subtitle struct {
	Path string
	// Language is a canonical BCP-47 tag the API accepts, or empty when unknown.
	Language string
	Label    string
	Default  bool
	Forced   bool
}

// The rest of this file ports the subtitle rules of apps/cinema/ingest/src/ffmpeg.ts and scan.ts.
var (
	// A file name token that can be a language, such as en, eng, or pt-br.
	languageToken = regexp.MustCompile(`(?i)^[a-z]{2,3}(?:-[a-z]{2})?$`)
	// File name tokens that describe a subtitle rather than give its language.
	subtitleFlagTokens = []string{"forced", "sdh", "cc", "hi", "default"}
	// A leading number some releases put on subtitle files, such as 2_English.srt.
	leadingNumber = regexp.MustCompile(`^\d+_`)

	captionsTitle     = regexp.MustCompile(`(?i)\b(sdh|cc|hi|captions?|hearing[- ]impaired)\b`)
	descriptionsTitle = regexp.MustCompile(`(?i)\b(ad|audio description|descriptions?)\b`)
	commentaryTitle   = regexp.MustCompile(`(?i)\bcommentary\b`)
)

// Subtitles writes each text subtitle inside src, then each loose subtitle file under src's
// folder, to WebVTT in dir. When none of those is a full English track, English picture
// subtitles are read with OCR as well; other picture subtitles are skipped. A track that fails is left out and its
// error joined into the returned one, so the caller can keep the tracks that worked.
func (c *Converter) Subtitles(ctx context.Context, src, dir string) ([]Subtitle, error) {
	streams, duration, err := probe(ctx, c.limits, src)
	if err != nil {
		return nil, err
	}
	sidecars, err := findSidecars(filepath.Dir(src))
	errs := []error{err}

	var embedded []Subtitle
	var mappings []string
	for _, s := range streams {
		if IsTextSubtitle(s) {
			embedded = append(embedded, streamSubtitle(s))
			mappings = append(mappings, "0:"+strconv.Itoa(s.Index))
		}
	}
	loose := make([]Subtitle, len(sidecars))
	for i, path := range sidecars {
		loose[i] = sidecar(path, src)
	}
	pictures := ocrStreams(streams)
	read := make([]Subtitle, len(pictures))
	for i, s := range pictures {
		read[i] = streamSubtitle(s)
	}
	all := slices.Concat(embedded, loose, read)
	if len(all) == 0 {
		return nil, errors.Join(errs...)
	}
	if err := os.MkdirAll(dir, constants.JobDirPerm); err != nil {
		return nil, errors.Join(append(errs, err)...)
	}
	for i := range all {
		all[i].Path = filepath.Join(dir, vttName(i, all[i].Language))
	}
	embedded, loose, read = all[:len(embedded)], all[len(embedded):len(embedded)+len(loose)], all[len(embedded)+len(loose):]

	ok := make([]bool, len(all))
	// One pass reads a large file once for all its tracks. Only when that fails is each track
	// tried alone, so one bad track does not lose the rest. A stalled pass is not retried,
	// since each retry would wait out the same stall. Only the one pass reports progress.
	var whole error
	if len(embedded) > 0 {
		progress := newRunsProgress(ctx, duration, 1)
		whole = c.writeVTT(ctx, src, mappings, embedded, progress.next())
		progress.end()
	}
	if errors.Is(whole, ErrStalled) {
		errs = append(errs, fmt.Errorf("subtitles: %w", whole))
	} else if whole != nil {
		for i := range embedded {
			if err := c.writeVTT(ctx, src, mappings[i:i+1], embedded[i:i+1], nil); err != nil {
				errs = append(errs, fmt.Errorf("subtitle %s: %w", mappings[i], err))
				continue
			}
			ok[i] = true
		}
	} else {
		for i := range embedded {
			ok[i] = true
		}
	}
	for i, path := range sidecars {
		if err := c.writeVTT(ctx, path, []string{"0:s:0"}, loose[i:i+1], nil); err != nil {
			errs = append(errs, fmt.Errorf("subtitle file %s: %w", filepath.Base(path), err))
			continue
		}
		ok[len(embedded)+i] = true
	}
	// A text track is always more accurate, so OCR runs only when no full English one was
	// written. A forced track holds only signs and foreign lines, so it does not count.
	hasEnglish := false
	for i := range len(embedded) + len(loose) {
		hasEnglish = hasEnglish || ok[i] && !all[i].Forced && SameLanguage(all[i].Language, constants.OCRLanguage)
	}
	if len(pictures) > 0 && !hasEnglish {
		done, err := c.readPictures(ctx, src, pictures, read)
		errs = append(errs, err)
		copy(ok[len(embedded)+len(loose):], done)
	}

	var subs []Subtitle
	for i, sub := range all {
		if ok[i] {
			subs = append(subs, sub)
		}
	}
	return subs, errors.Join(errs...)
}

// streamSubtitle reads a subtitle stream's language, title, and flags.
func streamSubtitle(s Stream) Subtitle {
	return Subtitle{Language: CleanLanguage(s.Language), Label: s.Title, Default: s.Default, Forced: s.Forced}
}

// writeVTT writes each mapped stream of input to its subtitle's path as WebVTT, in one pass.
// Progress moves only at each cue, so the whole run gets the deadline sized by the input.
// report, when set, hears how far into the input each cue is.
func (c *Converter) writeVTT(ctx context.Context, input string, mappings []string, subs []Subtitle, report func(time.Duration)) error {
	args := []string{"-nostdin", "-v", "error", "-y", "-i", input}
	for i, m := range mappings {
		args = append(args, "-map", m, "-c:s", "webvtt", "-f", "webvtt", subs[i].Path)
	}
	return runFFmpeg(ctx, c.limits, watch{sizeOf: input, report: report}, args)
}

// IsTextSubtitle reports whether a stream is a subtitle that becomes WebVTT without OCR.
func IsTextSubtitle(s Stream) bool {
	return s.Type == "subtitle" && slices.Contains(constants.TextSubtitleCodecs, s.Codec)
}

// IsSubtitleFile reports whether a path names a loose subtitle file.
func IsSubtitleFile(path string) bool {
	return slices.Contains(constants.SubtitleExtensions, strings.ToLower(filepath.Ext(path)))
}

// CleanLanguage turns a container or file name language tag into a canonical BCP-47 tag of
// language, script, and region, or empty when it is missing, und, or unknown, so an odd tag
// never makes the API refuse the track.
func CleanLanguage(raw string) string {
	tag, err := language.Parse(strings.ReplaceAll(strings.TrimSpace(raw), "_", "-"))
	if err != nil {
		return ""
	}
	base, script, region := tag.Raw()
	if base.String() == "und" || display.English.Languages().Name(base) == "" {
		return ""
	}
	parts := []string{base.String()}
	if s := script.String(); s != "Zzzz" {
		parts = append(parts, s)
	}
	if r := region.String(); r != "ZZ" {
		parts = append(parts, r)
	}
	return strings.Join(parts, "-")
}

// SameLanguage reports whether a stream's language tag, such as hin or hi-IN, names the same
// language as want, such as hi. Empty or unknown tags never match.
func SameLanguage(tag, want string) bool {
	a, _, _ := strings.Cut(CleanLanguage(tag), "-")
	b, _, _ := strings.Cut(CleanLanguage(want), "-")
	return a != "" && a == b
}

// findSidecars lists the subtitle files anywhere under dir. The fetcher only puts the video and
// the subtitle files that belong to it there.
func findSidecars(dir string) ([]string, error) {
	var paths []string
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && IsSubtitleFile(path) {
			paths = append(paths, path)
		}
		return nil
	})
	return paths, err
}

// sidecar reads language, forced flag, and a label from a subtitle file name, such as
// Movie.2020.en.forced.srt beside Movie.2020.mkv, or Subs/2_English.srt.
func sidecar(path, videoPath string) Subtitle {
	name := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	stem := strings.TrimSuffix(filepath.Base(videoPath), filepath.Ext(videoPath))
	rest := strings.TrimPrefix(name, stem)
	var sub Subtitle
	var lang string
	var label []string
	for token := range strings.SplitSeq(rest, ".") {
		lower := strings.ToLower(token)
		switch {
		case token == "":
		case lower == "forced":
			sub.Forced = true
		case lang == "" && languageToken.MatchString(token) && !slices.Contains(subtitleFlagTokens, lower):
			lang = lower
		default:
			label = append(label, token)
		}
	}
	sub.Language = CleanLanguage(lang)
	sub.Label = strings.TrimSpace(leadingNumber.ReplaceAllString(strings.Join(label, " "), ""))
	return sub
}

// subtitleTitle adds CC, Audio Description, and Commentary to a stream's title when its flags
// say so and the title does not, so such tracks stay apart in the player menu.
func subtitleTitle(title string, disposition map[string]int) string {
	add := func(q string) {
		if title == "" {
			title = q
		} else {
			title += " (" + q + ")"
		}
	}
	if (disposition["hearing_impaired"] == 1 || disposition["captions"] == 1) && !captionsTitle.MatchString(title) {
		add("CC")
	}
	if disposition["descriptions"] == 1 && !descriptionsTitle.MatchString(title) {
		add("Audio Description")
	}
	if disposition["comment"] == 1 && !commentaryTitle.MatchString(title) {
		add("Commentary")
	}
	return title
}

// vttName names the nth track, such as 0.en.vtt, which is also its stored file name.
func vttName(n int, lang string) string {
	if lang == "" {
		lang = "und"
	}
	return strconv.Itoa(n) + "." + lang + constants.VTTExt
}
