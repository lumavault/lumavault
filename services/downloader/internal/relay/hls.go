package relay

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// hlsState holds one job's probed stream layout, planned segments, and cached init.mp4.
type hlsState struct {
	probe    probeInfo
	localURL string
	indexed  bool
	segments []segment

	initMu    sync.Mutex
	initBytes []byte
}

// prepareHLS reads the file's keyframe index (fetching Cues or moov at the end player-first
// when needed) and plans fixed VOD segments, or falls back to a growing EVENT playlist.
func (r *Relay) prepareHLS(ctx context.Context, j *job, m Media, info probeInfo, localURL string) *hlsState {
	tr := &trackedReader{r: r, j: j, m: m, rd: m.NewReader(ctx)}
	keyframes, indexDur, ok := readIndex(tr, m.Size())
	tr.rd.Close()

	if info.duration <= 0 && indexDur > 0 {
		info.duration = indexDur
	}
	state := &hlsState{
		probe:    info,
		localURL: localURL,
	}
	if ok && info.duration > 0 {
		if segs := planSegments(keyframes, info.duration, constants.RelayHLSTargetSegmentDuration); len(segs) > 0 {
			state.indexed = true
			state.segments = segs
		}
	}
	return state
}

// currentSegments returns the segments currently exposed in the playlist and whether the
// playlist is complete (ENDLIST).
func (h *hlsState) currentSegments(m Media) (segs []segment, ended bool) {
	if h.indexed {
		return h.segments, true
	}
	size := m.Size()
	ready := contiguousReadyBytes(m, size)
	complete := size > 0 && ready >= size

	var avail time.Duration
	switch {
	case complete && h.probe.duration > 0:
		avail = h.probe.duration
	case h.probe.duration > 0 && size > 0:
		avail = time.Duration(float64(h.probe.duration) * float64(ready) / float64(size))
	default:
		chunks := max(int64(1), ready/constants.RelayServableBytes)
		avail = time.Duration(chunks) * constants.RelayHLSTargetSegmentDuration
	}
	target := constants.RelayHLSTargetSegmentDuration
	if avail < target {
		if h.probe.duration > 0 && h.probe.duration < target {
			avail = h.probe.duration
		} else if !complete {
			avail = target
		}
	}
	if avail <= 0 {
		return nil, complete
	}
	for start := time.Duration(0); start < avail; start += target {
		end := min(start+target, avail)
		if end-start < constants.RelayHLSMinTailSegmentDuration && len(segs) > 0 {
			segs[len(segs)-1].End = end
			break
		}
		segs = append(segs, segment{Start: start, End: end})
	}
	return segs, complete
}

// contiguousReadyBytes finds the longest prefix [0, n) of m already on disk via binary search.
func contiguousReadyBytes(m Media, size int64) int64 {
	if size <= 0 {
		return 0
	}
	if m.Ready(0, size) {
		return size
	}
	lo, hi := int64(0), size
	for lo < hi {
		mid := lo + (hi-lo+1)/2
		if m.Ready(0, mid) {
			lo = mid
		} else {
			hi = mid - 1
		}
	}
	return lo
}

// renderVideoPlaylist builds the HLS v7 fMP4 video playlist carrying rawToken on the init
// segment and every media segment link.
func (h *hlsState) renderVideoPlaylist(m Media, rawToken string) string {
	tok := url.QueryEscape(rawToken)
	mapLine := fmt.Sprintf("#EXT-X-MAP:URI=\"%s?%s=%s\"\n", constants.RelayHLSInitName, constants.RelayTokenParam, tok)
	return h.renderMediaPlaylist(m, mapLine, func(i int) string {
		return fmt.Sprintf("%s%d%s?%s=%s", constants.RelayHLSSegmentPrefix, i, constants.RelayHLSSegmentExt, constants.RelayTokenParam, tok)
	})
}

// renderMediaPlaylist lists the current segments, linking segment i as link(i), after the
// optional header lines in extra. Video and subtitle playlists share it so they list the same
// segments.
func (h *hlsState) renderMediaPlaylist(m Media, extra string, link func(i int) string) string {
	segs, ended := h.currentSegments(m)
	targetSec := int(math.Ceil(constants.RelayHLSTargetSegmentDuration.Seconds()))
	for _, s := range segs {
		if d := int(math.Ceil(s.duration().Seconds())); d > targetSec {
			targetSec = d
		}
	}
	var b strings.Builder
	b.WriteString("#EXTM3U\n")
	b.WriteString("#EXT-X-VERSION:7\n")
	fmt.Fprintf(&b, "#EXT-X-TARGETDURATION:%d\n", max(1, targetSec))
	b.WriteString("#EXT-X-MEDIA-SEQUENCE:0\n")
	if h.indexed {
		b.WriteString("#EXT-X-PLAYLIST-TYPE:VOD\n")
	} else {
		b.WriteString("#EXT-X-PLAYLIST-TYPE:EVENT\n")
	}
	b.WriteString(extra)
	for i, s := range segs {
		fmt.Fprintf(&b, "#EXTINF:%.6f,\n", s.duration().Seconds())
		b.WriteString(link(i))
		b.WriteString("\n")
	}
	if ended {
		b.WriteString("#EXT-X-ENDLIST\n")
	}
	return b.String()
}

// getInit returns the cached fMP4 initialization segment (ftyp + moov), generating it once from
// segment 0 on the first request.
func (h *hlsState) getInit(ctx context.Context, m Media) ([]byte, error) {
	if out := h.cachedInit(); out != nil {
		return out, nil
	}

	segs, _ := h.currentSegments(m)
	if len(segs) == 0 {
		return nil, errors.New("no segments available")
	}
	initBytes, _, err := h.generate(ctx, segs[0])
	if err != nil {
		return nil, err
	}
	h.initMu.Lock()
	if len(h.initBytes) == 0 {
		h.initBytes = initBytes
	}
	out := h.initBytes
	h.initMu.Unlock()
	return out, nil
}

// cachedInit returns init.mp4 once generated, or nil.
func (h *hlsState) cachedInit() []byte {
	h.initMu.Lock()
	defer h.initMu.Unlock()
	if len(h.initBytes) == 0 {
		return nil
	}
	return h.initBytes
}

// getSegment generates one on-demand fMP4 media segment (moof + mdat) with ffmpeg.
func (h *hlsState) getSegment(ctx context.Context, m Media, index int) ([]byte, bool, error) {
	segs, _ := h.currentSegments(m)
	if index < 0 || index >= len(segs) {
		return nil, false, nil
	}
	initBytes, mediaBytes, err := h.generate(ctx, segs[index])
	if err != nil {
		return nil, true, err
	}
	h.initMu.Lock()
	if len(h.initBytes) == 0 && len(initBytes) > 0 {
		h.initBytes = initBytes
	}
	h.initMu.Unlock()
	return mediaBytes, true, nil
}

func (h *hlsState) generate(ctx context.Context, seg segment) (initBytes, mediaBytes []byte, err error) {
	ctx, cancel := context.WithTimeout(ctx, constants.RelaySegmentTimeout)
	defer cancel()
	args := h.ffmpegArgs(seg)
	raw, err := runTool(ctx, constants.FFmpegBinary, args, nil)
	if err != nil {
		return nil, nil, err
	}
	return splitFMP4(raw, seg.Start)
}

func (h *hlsState) ffmpegArgs(seg segment) []string {
	args := []string{"-nostdin", "-v", "error"}
	if seg.Start > 0 {
		args = append(args, "-ss", formatSeconds(seg.Start))
	}
	args = append(args, "-i", h.localURL, "-copyts", "-to", formatSeconds(seg.End))
	if seg.Start > 0 {
		args = append(args, "-avoid_negative_ts", "disabled")
	} else {
		args = append(args, "-avoid_negative_ts", "make_non_negative")
	}
	args = append(args, "-map", "0:"+strconv.Itoa(h.probe.video.index))
	if h.probe.audio != nil {
		args = append(args, "-map", "0:"+strconv.Itoa(h.probe.audio.index))
	}
	args = append(args,
		"-sn", "-dn",
		"-c:v", "copy",
		"-video_track_timescale", strconv.Itoa(constants.RelayHLSVideoTimescale),
	)
	if a := h.probe.audio; a != nil {
		if a.codec == "aac" {
			args = append(args, "-c:a", "copy")
		} else {
			ch := a.channels
			if ch <= 0 {
				ch = constants.DefaultAudioChannels
			}
			ch = min(ch, constants.AACMaxChannels)
			sr := a.sampleRate
			if sr <= 0 {
				sr = constants.RelayHLSDefaultAudioSampleRate
			}
			bitrate := constants.AACStereoBitrate
			if ch > 2 {
				bitrate = constants.AACSurroundBitrate
			}
			args = append(args,
				"-c:a", "aac",
				"-ac", strconv.Itoa(ch),
				"-ar", strconv.Itoa(sr),
				"-b:a", bitrate,
			)
		}
	}
	return append(args,
		"-movflags", "frag_keyframe+empty_moov+default_base_moof+frag_discont",
		"-f", "mp4",
		"pipe:1",
	)
}

func formatSeconds(d time.Duration) string {
	return strconv.FormatFloat(d.Seconds(), 'f', 6, 64)
}

type mp4Fragment struct {
	raw       []byte
	trafCount int
	firstTFDT uint64
	hasTFDT   bool
}

// splitFMP4 separates ffmpeg's fMP4 output into the init segment (ftyp + moov) and media
// fragments (moof + mdat). When segStart > 0, it drops any leading video-only pre-roll
// fragment that ffmpeg included from a backward keyframe seek before segStart.
func splitFMP4(raw []byte, segStart time.Duration) (initBytes, mediaBytes []byte, err error) {
	var fragments []mp4Fragment
	pos := 0
	for pos+8 <= len(raw) {
		sz := int(binary.BigEndian.Uint32(raw[pos : pos+4]))
		typ := string(raw[pos+4 : pos+8])
		if sz < 8 || pos+sz > len(raw) {
			break
		}
		box := raw[pos : pos+sz]
		pos += sz
		switch typ {
		case "ftyp", "moov":
			initBytes = append(initBytes, box...)
		case "moof":
			trafs, tfdt, hasTFDT := inspectMoof(box[8:])
			frag := mp4Fragment{
				raw:       append([]byte(nil), box...),
				trafCount: trafs,
				firstTFDT: tfdt,
				hasTFDT:   hasTFDT,
			}
			// Pair with the immediately following mdat box.
			if pos+8 <= len(raw) {
				msz := int(binary.BigEndian.Uint32(raw[pos : pos+4]))
				mtyp := string(raw[pos+4 : pos+8])
				if mtyp == "mdat" && msz >= 8 && pos+msz <= len(raw) {
					frag.raw = append(frag.raw, raw[pos:pos+msz]...)
					pos += msz
				}
			}
			fragments = append(fragments, frag)
		}
	}
	if len(initBytes) == 0 || len(fragments) == 0 {
		return nil, nil, errors.New("ffmpeg produced an incomplete fMP4 segment")
	}

	// Drop leading video-only pre-roll fragments more than 500ms before segStart when a later
	// fragment exists at or after the requested start.
	if segStart > 500*time.Millisecond && len(fragments) > 1 {
		cutoff := uint64((segStart - 500*time.Millisecond).Seconds() * float64(constants.RelayHLSVideoTimescale))
		for len(fragments) > 1 && fragments[0].trafCount == 1 && fragments[0].hasTFDT && fragments[0].firstTFDT < cutoff {
			fragments = fragments[1:]
		}
	}
	for _, f := range fragments {
		mediaBytes = append(mediaBytes, f.raw...)
	}
	return initBytes, mediaBytes, nil
}

func inspectMoof(body []byte) (trafCount int, firstTFDT uint64, hasTFDT bool) {
	walkBoxes(body, func(typ string, b []byte) {
		if typ != "traf" {
			return
		}
		trafCount++
		if hasTFDT {
			return
		}
		walkBoxes(b, func(ctyp string, cb []byte) {
			if ctyp != "tfdt" || len(cb) < 8 {
				return
			}
			switch cb[0] {
			case 0:
				firstTFDT = uint64(binary.BigEndian.Uint32(cb[4:8]))
				hasTFDT = true
			case 1:
				if len(cb) >= 12 {
					firstTFDT = binary.BigEndian.Uint64(cb[4:12])
					hasTFDT = true
				}
			}
		})
	})
	return
}

// parseSegmentIndex parses seg-<n>.m4s and returns n.
func parseSegmentIndex(name string) (int, bool) {
	rest, ok := strings.CutPrefix(name, constants.RelayHLSSegmentPrefix)
	if !ok {
		return 0, false
	}
	num, ok := strings.CutSuffix(rest, constants.RelayHLSSegmentExt)
	if !ok || num == "" {
		return 0, false
	}
	n, err := strconv.Atoi(num)
	if err != nil || n < 0 {
		return 0, false
	}
	return n, true
}
