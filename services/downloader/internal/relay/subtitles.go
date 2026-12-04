package relay

import (
	"bytes"
	"context"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"golang.org/x/text/language"
	"golang.org/x/text/language/display"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// renderMaster builds the master playlist: one video variant, and one subtitle track per
// embedded text subtitle stream. Every track is DEFAULT=NO and AUTOSELECT=NO, so the player,
// not hls.js or Safari, picks which one shows.
func (h *hlsState) renderMaster(m Media, rawToken string) string {
	tok := url.QueryEscape(rawToken)
	var b strings.Builder
	b.WriteString("#EXTM3U\n")
	b.WriteString("#EXT-X-VERSION:7\n")
	for i, name := range trackNames(h.probe.subtitles) {
		s := h.probe.subtitles[i]
		fmt.Fprintf(&b, "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"%s\",NAME=\"%s\"", constants.RelayHLSSubtitleGroupID, name)
		if s.language != "" {
			fmt.Fprintf(&b, ",LANGUAGE=\"%s\"", s.language)
		}
		forced := "NO"
		if s.forced {
			forced = "YES"
		}
		fmt.Fprintf(&b, ",DEFAULT=NO,AUTOSELECT=NO,FORCED=%s,URI=\"%s%d%s?%s=%s\"\n",
			forced, constants.RelayHLSSubtitlePrefix, i, constants.RelayHLSPlaylistExt, constants.RelayTokenParam, tok)
	}
	fmt.Fprintf(&b, "#EXT-X-STREAM-INF:BANDWIDTH=%d", h.bandwidth(m))
	if len(h.probe.subtitles) > 0 {
		fmt.Fprintf(&b, ",SUBTITLES=\"%s\"", constants.RelayHLSSubtitleGroupID)
	}
	fmt.Fprintf(&b, "\n%s?%s=%s\n", constants.RelayHLSVideoPlaylistName, constants.RelayTokenParam, tok)
	return b.String()
}

// bandwidth estimates the file's average bit rate, which the master playlist must state.
func (h *hlsState) bandwidth(m Media) int64 {
	if sec := h.probe.duration.Seconds(); sec > 0 && m.Size() > 0 {
		return max(1, int64(float64(m.Size())*8/sec))
	}
	return constants.RelayHLSFallbackBandwidth
}

// renderSubtitlePlaylist lists subtitle track n's WebVTT fragments, one per video segment. ok
// is false when the file has no track n.
func (h *hlsState) renderSubtitlePlaylist(m Media, n int, rawToken string) (string, bool) {
	if n < 0 || n >= len(h.probe.subtitles) {
		return "", false
	}
	tok := url.QueryEscape(rawToken)
	return h.renderMediaPlaylist(m, "", func(i int) string {
		return fmt.Sprintf("%s%d-%d%s?%s=%s", constants.RelayHLSSubtitlePrefix, n, i, constants.RelayHLSSubtitleSegmentExt, constants.RelayTokenParam, tok)
	}), true
}

// getSubtitleSegment cuts the cues of subtitle track n that overlap segment i, with ffmpeg
// reading through the bridge so the segment's bytes are fetched player-first. found is false
// when the track or segment does not exist.
func (h *hlsState) getSubtitleSegment(ctx context.Context, m Media, n, i int) (data []byte, found bool, err error) {
	segs, _ := h.currentSegments(m)
	if n < 0 || n >= len(h.probe.subtitles) || i < 0 || i >= len(segs) {
		return nil, false, nil
	}
	seg := segs[i]
	ctx, cancel := context.WithTimeout(ctx, constants.RelaySegmentTimeout)
	defer cancel()
	args := []string{"-nostdin", "-v", "error"}
	if seg.Start > 0 {
		args = append(args, "-ss", formatSeconds(seg.Start))
	}
	args = append(args,
		"-i", h.localURL,
		"-copyts", "-to", formatSeconds(seg.End),
		"-map", "0:"+strconv.Itoa(h.probe.subtitles[n].index),
		"-c:s", "webvtt", "-f", "webvtt", "pipe:1",
	)
	raw, err := runTool(ctx, constants.FFmpegBinary, args)
	if err != nil {
		return nil, true, err
	}
	return filterCues(raw, seg.Start, seg.End), true, nil
}

// filterCues keeps the cues of a WebVTT file that overlap [start, end) and adds the timestamp
// map. ffmpeg's input seek lands on the keyframe before start, so it also writes cues that
// end before the segment begins.
func filterCues(vtt []byte, start, end time.Duration) []byte {
	text := strings.ReplaceAll(string(vtt), "\r\n", "\n")
	var b bytes.Buffer
	b.WriteString("WEBVTT\n")
	b.WriteString(constants.RelayHLSTimestampMap)
	b.WriteString("\n")
	for i, block := range strings.Split(text, "\n\n") {
		block = strings.Trim(block, "\n")
		if i == 0 || block == "" {
			continue
		}
		cueStart, cueEnd, ok := cueTimes(block)
		if !ok || cueStart >= end || cueEnd <= start {
			continue
		}
		b.WriteString("\n")
		b.WriteString(block)
		b.WriteString("\n")
	}
	return b.Bytes()
}

// cueTimes reads the timing line of a WebVTT cue block, such as 00:01.000 --> 00:03.000.
func cueTimes(block string) (start, end time.Duration, ok bool) {
	for line := range strings.SplitSeq(block, "\n") {
		before, after, found := strings.Cut(line, "-->")
		if !found {
			continue
		}
		fields := strings.Fields(after)
		if len(fields) == 0 {
			return 0, 0, false
		}
		start, okStart := parseCueTime(strings.TrimSpace(before))
		end, okEnd := parseCueTime(fields[0])
		return start, end, okStart && okEnd
	}
	return 0, 0, false
}

// parseCueTime reads a WebVTT timestamp, hh:mm:ss.ttt or mm:ss.ttt.
func parseCueTime(s string) (time.Duration, bool) {
	parts := strings.Split(s, ":")
	if len(parts) < 2 || len(parts) > 3 {
		return 0, false
	}
	sec, err := strconv.ParseFloat(parts[len(parts)-1], 64)
	if err != nil {
		return 0, false
	}
	total := sec
	for i, p := range parts[:len(parts)-1] {
		v, err := strconv.Atoi(p)
		if err != nil {
			return 0, false
		}
		unit := 60.0
		if len(parts) == 3 && i == 0 {
			unit = 3600
		}
		total += float64(v) * unit
	}
	return time.Duration(total * float64(time.Second)), true
}

// trackNames gives each subtitle track a unique playlist name: its label, or else its
// language's English name, numbered when two would match.
func trackNames(subs []subtitleStream) []string {
	names := make([]string, len(subs))
	seen := map[string]int{}
	for i, s := range subs {
		name := attrSafe(s.label)
		if name == "" && s.language != "" {
			if tag, err := language.Parse(s.language); err == nil {
				name = display.English.Tags().Name(tag)
			}
		}
		if name == "" {
			name = "Subtitles"
		}
		seen[name]++
		if n := seen[name]; n > 1 {
			name += " " + strconv.Itoa(n)
		}
		names[i] = name
	}
	return names
}

// attrSafe drops what an HLS quoted-string attribute cannot hold: double quotes and line breaks.
func attrSafe(s string) string {
	s = strings.NewReplacer("\"", "'", "\r", " ", "\n", " ").Replace(s)
	return strings.TrimSpace(s)
}

// parseSubtitleName reads subs-<n>.m3u8 (a track playlist) or subs-<n>-<i>.vtt (fragment i of
// track n).
func parseSubtitleName(name string) (n, i int, playlist, ok bool) {
	rest, ok := strings.CutPrefix(name, constants.RelayHLSSubtitlePrefix)
	if !ok {
		return 0, 0, false, false
	}
	if num, isPlaylist := strings.CutSuffix(rest, constants.RelayHLSPlaylistExt); isPlaylist {
		n, ok := parseIndex(num)
		return n, 0, true, ok
	}
	pair, isSegment := strings.CutSuffix(rest, constants.RelayHLSSubtitleSegmentExt)
	if !isSegment {
		return 0, 0, false, false
	}
	nStr, iStr, found := strings.Cut(pair, "-")
	if !found {
		return 0, 0, false, false
	}
	n, okN := parseIndex(nStr)
	i, okI := parseIndex(iStr)
	return n, i, false, okN && okI
}

func parseIndex(s string) (int, bool) {
	if s == "" {
		return 0, false
	}
	v, err := strconv.Atoi(s)
	return v, err == nil && v >= 0
}
