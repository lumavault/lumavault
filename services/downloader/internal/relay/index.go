package relay

import (
	"encoding/binary"
	"io"
	"math"
	"slices"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// segment is one HLS segment's time range in the source timeline.
type segment struct {
	Start time.Duration
	End   time.Duration
}

func (s segment) duration() time.Duration { return s.End - s.Start }

// readIndex reads the video keyframe index and total duration from an MKV/WebM or MP4 stream
// without scanning media data. When the index sits at the end (MKV Cues or trailing MP4 moov),
// it seeks straight to it so the underlying reader fetches those pieces player-first.
func readIndex(r io.ReadSeeker, size int64) (keyframes []time.Duration, duration time.Duration, ok bool) {
	if size < 8 {
		return nil, 0, false
	}
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return nil, 0, false
	}
	var head [8]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return nil, 0, false
	}
	if head[0] == 0x1a && head[1] == 0x45 && head[2] == 0xdf && head[3] == 0xa3 {
		return readMKVIndex(r, size)
	}
	switch string(head[4:8]) {
	case "ftyp", "moov", "mdat", "free", "skip", "wide":
		return readMP4Index(r, size)
	}
	return nil, 0, false
}

// planSegments groups sorted keyframe timestamps into segments of at least target duration,
// keeping every boundary on a real keyframe so video can be copied cleanly.
func planSegments(keyframes []time.Duration, duration, target time.Duration) []segment {
	if duration <= 0 {
		return nil
	}
	if target <= 0 {
		target = constants.RelayHLSTargetSegmentDuration
	}
	clean := make([]time.Duration, 0, len(keyframes))
	for _, kf := range keyframes {
		if kf >= 0 && kf < duration {
			clean = append(clean, kf)
		}
	}
	slices.Sort(clean)
	clean = slices.Compact(clean)
	if len(clean) == 0 {
		return nil
	}
	var segs []segment
	start := time.Duration(0)
	for _, kf := range clean {
		if kf-start >= target {
			segs = append(segs, segment{Start: start, End: kf})
			start = kf
		}
	}
	if duration > start {
		if len(segs) > 0 && duration-start < constants.RelayHLSMinTailSegmentDuration {
			segs[len(segs)-1].End = duration
		} else {
			segs = append(segs, segment{Start: start, End: duration})
		}
	}
	return segs
}

// Matroska / EBML element IDs used to locate and parse Cues, Info, and Tracks.
const (
	ebmlHeaderID        uint32 = 0x1A45DFA3
	mkvSegmentID        uint32 = 0x18538067
	mkvSeekHeadID       uint32 = 0x114D9B74
	mkvSeekID           uint32 = 0x4DBB
	mkvSeekElementID    uint32 = 0x53AB
	mkvSeekPositionID   uint32 = 0x53AC
	mkvInfoID           uint32 = 0x1549A966
	mkvTimestampScaleID uint32 = 0x2AD7B1
	mkvDurationID       uint32 = 0x4489
	mkvTracksID         uint32 = 0x1654AE6B
	mkvTrackEntryID     uint32 = 0xAE
	mkvTrackNumberID    uint32 = 0xD7
	mkvTrackTypeID      uint32 = 0x83
	mkvClusterID        uint32 = 0x1F43B675
	mkvCuesID           uint32 = 0x1C53BB6B
	mkvCuePointID       uint32 = 0xBB
	mkvCueTimeID        uint32 = 0xB3
	mkvCueTrackPosID    uint32 = 0xB7
	mkvCueTrackID       uint32 = 0xF7

	mkvDefaultTimestampScale uint64 = 1_000_000
	mkvTrackTypeVideo        uint64 = 1
	// Cap in-memory metadata element reads so a corrupt file cannot allocate unbounded memory.
	mkvMaxMetaBytes int64 = 32 << 20
)

func readMKVIndex(r io.ReadSeeker, size int64) ([]time.Duration, time.Duration, bool) {
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return nil, 0, false
	}
	// Walk past EBML header to find the Segment element.
	var segStart, segEnd int64
	pos := int64(0)
	for pos < size {
		id, elemSize, unknown, hdrLen, err := readEBMLHeader(r)
		if err != nil {
			return nil, 0, false
		}
		dataStart := pos + hdrLen
		if id == mkvSegmentID {
			segStart = dataStart
			if unknown || dataStart+elemSize > size {
				segEnd = size
			} else {
				segEnd = dataStart + elemSize
			}
			break
		}
		if unknown {
			return nil, 0, false
		}
		pos = dataStart + elemSize
		if _, err := r.Seek(pos, io.SeekStart); err != nil {
			return nil, 0, false
		}
	}
	if segStart == 0 {
		return nil, 0, false
	}

	seeks := map[uint32]int64{}
	var secondSeekHeads []int64
	timestampScale := mkvDefaultTimestampScale
	var rawDuration float64
	var hasInfo, hasTracks, hasCues bool
	var videoTrack uint64
	var cuePoints []mkvCue

	// Scan top-level Segment elements until the first Cluster so we never read media bytes.
	pos = segStart
	for pos < segEnd {
		if _, err := r.Seek(pos, io.SeekStart); err != nil {
			break
		}
		id, elemSize, unknown, hdrLen, err := readEBMLHeader(r)
		if err != nil {
			break
		}
		dataStart := pos + hdrLen
		if id == mkvClusterID {
			break
		}
		if unknown {
			break
		}
		nextPos := dataStart + elemSize
		if nextPos > segEnd {
			break
		}
		switch id {
		case mkvSeekHeadID:
			if buf, ok := readBounded(r, elemSize); ok {
				parseSeekHead(buf, seeks, &secondSeekHeads)
			}
		case mkvInfoID:
			if buf, ok := readBounded(r, elemSize); ok {
				timestampScale, rawDuration = parseMKVInfo(buf)
				hasInfo = true
			}
		case mkvTracksID:
			if buf, ok := readBounded(r, elemSize); ok {
				videoTrack = parseMKVVideoTrack(buf)
				hasTracks = true
			}
		case mkvCuesID:
			if buf, ok := readBounded(r, elemSize); ok {
				cuePoints = parseMKVCues(buf)
				hasCues = true
			}
		}
		pos = nextPos
	}

	// Follow any chained SeekHeads (some muxers put a second SeekHead at the end for Cues).
	for _, rel := range secondSeekHeads {
		if buf, ok := readElementAt(r, segStart+rel, segEnd, mkvSeekHeadID); ok {
			parseSeekHead(buf, seeks, nil)
		}
	}
	if !hasInfo {
		if rel, ok := seeks[mkvInfoID]; ok {
			if buf, ok := readElementAt(r, segStart+rel, segEnd, mkvInfoID); ok {
				timestampScale, rawDuration = parseMKVInfo(buf)
			}
		}
	}
	if !hasTracks {
		if rel, ok := seeks[mkvTracksID]; ok {
			if buf, ok := readElementAt(r, segStart+rel, segEnd, mkvTracksID); ok {
				videoTrack = parseMKVVideoTrack(buf)
			}
		}
	}
	if !hasCues {
		if rel, ok := seeks[mkvCuesID]; ok {
			if buf, ok := readElementAt(r, segStart+rel, segEnd, mkvCuesID); ok {
				cuePoints = parseMKVCues(buf)
			}
		}
	}
	if len(cuePoints) == 0 {
		return nil, 0, false
	}

	var duration time.Duration
	if rawDuration > 0 {
		duration = time.Duration(rawDuration * float64(timestampScale))
	}
	keyframes := make([]time.Duration, 0, len(cuePoints))
	for _, cp := range cuePoints {
		if videoTrack != 0 && len(cp.tracks) > 0 && !slices.Contains(cp.tracks, videoTrack) {
			continue
		}
		keyframes = append(keyframes, time.Duration(cp.time*timestampScale))
	}
	if len(keyframes) == 0 {
		for _, cp := range cuePoints {
			keyframes = append(keyframes, time.Duration(cp.time*timestampScale))
		}
	}
	slices.Sort(keyframes)
	keyframes = slices.Compact(keyframes)
	return keyframes, duration, len(keyframes) > 0
}

type mkvCue struct {
	time   uint64
	tracks []uint64
}

func readElementAt(r io.ReadSeeker, absPos, limit int64, wantID uint32) ([]byte, bool) {
	if absPos < 0 || absPos >= limit {
		return nil, false
	}
	if _, err := r.Seek(absPos, io.SeekStart); err != nil {
		return nil, false
	}
	id, elemSize, unknown, hdrLen, err := readEBMLHeader(r)
	if err != nil || id != wantID || unknown || absPos+hdrLen+elemSize > limit {
		return nil, false
	}
	return readBounded(r, elemSize)
}

func readBounded(r io.Reader, n int64) ([]byte, bool) {
	if n <= 0 || n > mkvMaxMetaBytes {
		return nil, false
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, false
	}
	return buf, true
}

func parseSeekHead(buf []byte, out map[uint32]int64, chained *[]int64) {
	for len(buf) > 0 {
		id, data, rest, ok := nextEBML(buf)
		if !ok {
			return
		}
		buf = rest
		if id != mkvSeekID {
			continue
		}
		var target uint32
		var pos int64 = -1
		for inner := data; len(inner) > 0; {
			cid, cdata, crest, ok := nextEBML(inner)
			if !ok {
				break
			}
			inner = crest
			switch cid {
			case mkvSeekElementID:
				target = uint32(readBigUint(cdata))
			case mkvSeekPositionID:
				pos = int64(readBigUint(cdata))
			}
		}
		if target == 0 || pos < 0 {
			continue
		}
		if target == mkvSeekHeadID && chained != nil {
			*chained = append(*chained, pos)
		} else if _, exists := out[target]; !exists {
			out[target] = pos
		}
	}
}

func parseMKVInfo(buf []byte) (timestampScale uint64, duration float64) {
	timestampScale = mkvDefaultTimestampScale
	for len(buf) > 0 {
		id, data, rest, ok := nextEBML(buf)
		if !ok {
			return
		}
		buf = rest
		switch id {
		case mkvTimestampScaleID:
			if v := readBigUint(data); v > 0 {
				timestampScale = v
			}
		case mkvDurationID:
			duration = readBigFloat(data)
		}
	}
	return
}

func parseMKVVideoTrack(buf []byte) uint64 {
	for len(buf) > 0 {
		id, data, rest, ok := nextEBML(buf)
		if !ok {
			return 0
		}
		buf = rest
		if id != mkvTrackEntryID {
			continue
		}
		var num, kind uint64
		for inner := data; len(inner) > 0; {
			cid, cdata, crest, ok := nextEBML(inner)
			if !ok {
				break
			}
			inner = crest
			switch cid {
			case mkvTrackNumberID:
				num = readBigUint(cdata)
			case mkvTrackTypeID:
				kind = readBigUint(cdata)
			}
		}
		if kind == mkvTrackTypeVideo && num > 0 {
			return num
		}
	}
	return 0
}

func parseMKVCues(buf []byte) []mkvCue {
	var cues []mkvCue
	for len(buf) > 0 {
		id, data, rest, ok := nextEBML(buf)
		if !ok {
			break
		}
		buf = rest
		if id != mkvCuePointID {
			continue
		}
		var cp mkvCue
		var hasTime bool
		for inner := data; len(inner) > 0; {
			cid, cdata, crest, ok := nextEBML(inner)
			if !ok {
				break
			}
			inner = crest
			switch cid {
			case mkvCueTimeID:
				cp.time = readBigUint(cdata)
				hasTime = true
			case mkvCueTrackPosID:
				for p := cdata; len(p) > 0; {
					pid, pdata, prest, ok := nextEBML(p)
					if !ok {
						break
					}
					p = prest
					if pid == mkvCueTrackID {
						cp.tracks = append(cp.tracks, readBigUint(pdata))
					}
				}
			}
		}
		if hasTime {
			cues = append(cues, cp)
		}
	}
	return cues
}

// readEBMLHeader reads one EBML element ID and size from r.
func readEBMLHeader(r io.Reader) (id uint32, size int64, unknown bool, hdrLen int64, err error) {
	var first [1]byte
	if _, err := io.ReadFull(r, first[:]); err != nil {
		return 0, 0, false, 0, err
	}
	idLen := vintLen(first[0])
	if idLen == 0 || idLen > 4 {
		return 0, 0, false, 0, io.ErrUnexpectedEOF
	}
	idBytes := make([]byte, idLen)
	idBytes[0] = first[0]
	if idLen > 1 {
		if _, err := io.ReadFull(r, idBytes[1:]); err != nil {
			return 0, 0, false, 0, err
		}
	}
	for _, b := range idBytes {
		id = (id << 8) | uint32(b)
	}

	if _, err := io.ReadFull(r, first[:]); err != nil {
		return 0, 0, false, 0, err
	}
	szLen := vintLen(first[0])
	if szLen == 0 || szLen > 8 {
		return 0, 0, false, 0, io.ErrUnexpectedEOF
	}
	szBytes := make([]byte, szLen)
	szBytes[0] = first[0]
	if szLen > 1 {
		if _, err := io.ReadFull(r, szBytes[1:]); err != nil {
			return 0, 0, false, 0, err
		}
	}
	mask := byte(0xFF >> szLen)
	val := uint64(szBytes[0] & mask)
	allOnes := (szBytes[0] & mask) == mask
	for _, b := range szBytes[1:] {
		val = (val << 8) | uint64(b)
		if b != 0xFF {
			allOnes = false
		}
	}
	return id, int64(val), allOnes, int64(idLen + szLen), nil
}

// nextEBML decodes one EBML element from an in-memory buffer.
func nextEBML(buf []byte) (id uint32, data, rest []byte, ok bool) {
	if len(buf) < 2 {
		return 0, nil, nil, false
	}
	idLen := vintLen(buf[0])
	if idLen == 0 || idLen > 4 || len(buf) < idLen+1 {
		return 0, nil, nil, false
	}
	for i := range idLen {
		id = (id << 8) | uint32(buf[i])
	}
	buf = buf[idLen:]
	szLen := vintLen(buf[0])
	if szLen == 0 || szLen > 8 || len(buf) < szLen {
		return 0, nil, nil, false
	}
	val := uint64(buf[0] & byte(0xFF>>szLen))
	for i := 1; i < szLen; i++ {
		val = (val << 8) | uint64(buf[i])
	}
	buf = buf[szLen:]
	if val > uint64(len(buf)) {
		return 0, nil, nil, false
	}
	return id, buf[:val], buf[val:], true
}

func vintLen(b byte) int {
	for i := range 8 {
		if b&(0x80>>i) != 0 {
			return i + 1
		}
	}
	return 0
}

func readBigUint(b []byte) uint64 {
	var v uint64
	for _, x := range b {
		v = (v << 8) | uint64(x)
	}
	return v
}

func readBigFloat(b []byte) float64 {
	switch len(b) {
	case 4:
		return float64(math.Float32frombits(binary.BigEndian.Uint32(b)))
	case 8:
		return math.Float64frombits(binary.BigEndian.Uint64(b))
	default:
		return 0
	}
}

// readMP4Index walks top-level ISO BMFF boxes to find moov (seeking past mdat when moov sits at
// the end), then reads the video track's stts and stss tables for keyframe timestamps.
func readMP4Index(r io.ReadSeeker, size int64) ([]time.Duration, time.Duration, bool) {
	pos := int64(0)
	for pos+8 <= size {
		if _, err := r.Seek(pos, io.SeekStart); err != nil {
			return nil, 0, false
		}
		var hdr [8]byte
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			return nil, 0, false
		}
		boxSize := int64(binary.BigEndian.Uint32(hdr[0:4]))
		boxType := string(hdr[4:8])
		hdrLen := int64(8)
		if boxSize == 1 {
			var ext [8]byte
			if _, err := io.ReadFull(r, ext[:]); err != nil {
				return nil, 0, false
			}
			boxSize = int64(binary.BigEndian.Uint64(ext[:]))
			hdrLen = 16
		} else if boxSize == 0 {
			boxSize = size - pos
		}
		if boxSize < hdrLen || pos+boxSize > size {
			return nil, 0, false
		}
		if boxType == "moov" {
			buf, ok := readBounded(r, boxSize-hdrLen)
			if !ok {
				return nil, 0, false
			}
			return parseMP4Moov(buf)
		}
		pos += boxSize
	}
	return nil, 0, false
}

func parseMP4Moov(moov []byte) ([]time.Duration, time.Duration, bool) {
	var movieDur time.Duration
	var keyframes []time.Duration
	walkBoxes(moov, func(typ string, body []byte) {
		switch typ {
		case "mvhd":
			if d := parseMP4Mvhd(body); d > 0 {
				movieDur = d
			}
		case "trak":
			if len(keyframes) > 0 {
				return
			}
			if kfs, td := parseMP4VideoTrak(body); len(kfs) > 0 {
				keyframes = kfs
				if movieDur == 0 {
					movieDur = td
				}
			}
		}
	})
	return keyframes, movieDur, len(keyframes) > 0
}

func parseMP4Mvhd(body []byte) time.Duration {
	if len(body) < 20 {
		return 0
	}
	switch body[0] {
	case 0:
		ts := binary.BigEndian.Uint32(body[12:16])
		dur := binary.BigEndian.Uint32(body[16:20])
		if ts > 0 {
			return time.Duration(float64(dur) / float64(ts) * float64(time.Second))
		}
	case 1:
		if len(body) < 32 {
			return 0
		}
		ts := binary.BigEndian.Uint32(body[20:24])
		dur := binary.BigEndian.Uint64(body[24:32])
		if ts > 0 {
			return time.Duration(float64(dur) / float64(ts) * float64(time.Second))
		}
	}
	return 0
}

type sttsEntry struct {
	count uint32
	delta uint32
}

func parseMP4VideoTrak(trak []byte) ([]time.Duration, time.Duration) {
	var isVideo bool
	var timescale uint32
	var dur uint64
	var stts []sttsEntry
	var stss []uint32

	walkBoxes(trak, func(typ string, body []byte) {
		if typ != "mdia" {
			return
		}
		walkBoxes(body, func(typ string, body []byte) {
			switch typ {
			case "hdlr":
				if len(body) >= 12 && string(body[8:12]) == "vide" {
					isVideo = true
				}
			case "mdhd":
				if len(body) >= 20 && body[0] == 0 {
					timescale = binary.BigEndian.Uint32(body[12:16])
					dur = uint64(binary.BigEndian.Uint32(body[16:20]))
				} else if len(body) >= 32 && body[0] == 1 {
					timescale = binary.BigEndian.Uint32(body[20:24])
					dur = binary.BigEndian.Uint64(body[24:32])
				}
			case "minf":
				walkBoxes(body, func(typ string, body []byte) {
					if typ != "stbl" {
						return
					}
					walkBoxes(body, func(typ string, body []byte) {
						switch typ {
						case "stts":
							stts = parseMP4Stts(body)
						case "stss":
							stss = parseMP4Stss(body)
						}
					})
				})
			}
		})
	})

	if !isVideo || timescale == 0 || len(stts) == 0 || len(stss) == 0 {
		return nil, 0
	}
	trackDur := time.Duration(float64(dur) / float64(timescale) * float64(time.Second))

	// Walk stts runs in order and record the decode timestamp of each 1-based sync sample in stss.
	keyframes := make([]time.Duration, 0, len(stss))
	var sampleIdx uint64 = 1
	var ticks uint64
	syncPos := 0
	for _, e := range stts {
		runEnd := sampleIdx + uint64(e.count)
		for syncPos < len(stss) && uint64(stss[syncPos]) < runEnd {
			target := uint64(stss[syncPos])
			if target >= sampleIdx {
				t := ticks + (target-sampleIdx)*uint64(e.delta)
				keyframes = append(keyframes, time.Duration(float64(t)/float64(timescale)*float64(time.Second)))
			}
			syncPos++
		}
		ticks += uint64(e.count) * uint64(e.delta)
		sampleIdx = runEnd
		if syncPos >= len(stss) {
			break
		}
	}
	return keyframes, trackDur
}

func parseMP4Stts(body []byte) []sttsEntry {
	if len(body) < 8 {
		return nil
	}
	n := int(binary.BigEndian.Uint32(body[4:8]))
	if len(body) < 8+n*8 {
		n = (len(body) - 8) / 8
	}
	out := make([]sttsEntry, n)
	for i := range n {
		off := 8 + i*8
		out[i] = sttsEntry{
			count: binary.BigEndian.Uint32(body[off : off+4]),
			delta: binary.BigEndian.Uint32(body[off+4 : off+8]),
		}
	}
	return out
}

func parseMP4Stss(body []byte) []uint32 {
	if len(body) < 8 {
		return nil
	}
	n := int(binary.BigEndian.Uint32(body[4:8]))
	if len(body) < 8+n*4 {
		n = (len(body) - 8) / 4
	}
	out := make([]uint32, n)
	for i := range n {
		off := 8 + i*4
		out[i] = binary.BigEndian.Uint32(body[off : off+4])
	}
	return out
}

// walkBoxes visits each child ISO BMFF box in buf.
func walkBoxes(buf []byte, fn func(typ string, body []byte)) {
	for len(buf) >= 8 {
		size := int64(binary.BigEndian.Uint32(buf[0:4]))
		typ := string(buf[4:8])
		hdr := int64(8)
		if size == 1 {
			if len(buf) < 16 {
				return
			}
			size = int64(binary.BigEndian.Uint64(buf[8:16]))
			hdr = 16
		} else if size == 0 {
			size = int64(len(buf))
		}
		if size < hdr || size > int64(len(buf)) {
			return
		}
		fn(typ, buf[hdr:size])
		buf = buf[size:]
	}
}
