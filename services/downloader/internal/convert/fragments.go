package convert

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"slices"
)

// errBadFMP4 marks a file that is not the single-track fragmented MP4 ffmpeg writes here.
var errBadFMP4 = errors.New("not a readable fragmented MP4")

// sample is one frame of a fragment. Its times are in the track's timescale.
type sample struct {
	duration uint32
	size     uint32
	flags    uint32
	// offset is how far the frame is shown after it is decoded.
	offset int32
}

// fragment is one moof box and the mdat after it.
type fragment struct {
	// pos and end are where the moof starts and the mdat ends in the file, and data where the
	// first frame starts.
	pos, data, end int64
	track          uint32
	// decodeStart is the first frame's decode time.
	decodeStart int64
	samples     []sample
}

// showStart is when the fragment's keyframe, its first frame in the file, is shown.
func (f fragment) showStart() int64 {
	return f.decodeStart + int64(f.samples[0].offset)
}

// duration is how much time the fragment covers, which is what the API lists as the segment's
// length.
func (f fragment) duration() int64 {
	var d int64
	for _, s := range f.samples {
		d += int64(s.duration)
	}
	return d
}

// showTimes lists when each frame is shown, in file order.
func (f fragment) showTimes() []int64 {
	times := make([]int64, len(f.samples))
	at := f.decodeStart
	for i, s := range f.samples {
		times[i] = at + int64(s.offset)
		at += int64(s.duration)
	}
	return times
}

// fragmented is the layout of a video-only fragmented MP4.
type fragmented struct {
	// init holds every byte before the first fragment.
	init      []byte
	timescale int64
	fragments []fragment
}

// readFragments reads the layout of the file in r, without its frames.
func readFragments(r io.ReaderAt, size int64) (fragmented, error) {
	var out fragmented
	for pos := int64(0); pos < size; {
		kind, header, length, err := boxAt(r, pos, size)
		if err != nil {
			return out, err
		}
		switch kind {
		case "moov", "moof":
			body := make([]byte, length-header)
			if _, err := r.ReadAt(body, pos+header); err != nil {
				return out, err
			}
			if kind == "moov" {
				if out.timescale = mediaTimescale(body); out.timescale == 0 {
					return out, fmt.Errorf("%w: no timescale", errBadFMP4)
				}
				break
			}
			if out.init == nil {
				out.init = make([]byte, pos)
				if _, err := r.ReadAt(out.init, 0); err != nil {
					return out, err
				}
			}
			f, err := parseMoof(body, pos)
			if err != nil {
				return out, err
			}
			out.fragments = append(out.fragments, f)
		case "mdat":
			if n := len(out.fragments); n > 0 {
				out.fragments[n-1].end = pos + length
			}
		}
		pos += length
	}
	if out.timescale == 0 || len(out.fragments) == 0 || out.fragments[len(out.fragments)-1].end == 0 {
		return out, fmt.Errorf("%w: no fragments", errBadFMP4)
	}
	return out, nil
}

// boxAt reads the header of the box at pos.
func boxAt(r io.ReaderAt, pos, size int64) (kind string, header, length int64, err error) {
	var h [16]byte
	n, err := r.ReadAt(h[:], pos)
	if n < 8 {
		return "", 0, 0, fmt.Errorf("%w: cut off at %d: %w", errBadFMP4, pos, err)
	}
	header, length = 8, int64(binary.BigEndian.Uint32(h[:]))
	if length == 1 && n == 16 {
		header, length = 16, int64(binary.BigEndian.Uint64(h[8:]))
	}
	if length < header || length > size-pos {
		return "", 0, 0, fmt.Errorf("%w: bad box at %d", errBadFMP4, pos)
	}
	return string(h[4:8]), header, length, nil
}

// findBox returns the body of the first box found by following path down from body, or nil.
func findBox(body []byte, path ...string) []byte {
	for len(body) >= 8 {
		length := int(binary.BigEndian.Uint32(body))
		if length < 8 || length > len(body) {
			return nil
		}
		if string(body[4:8]) == path[0] {
			if len(path) == 1 {
				return body[8:length]
			}
			return findBox(body[8:length], path[1:]...)
		}
		body = body[length:]
	}
	return nil
}

func mediaTimescale(moov []byte) int64 {
	mdhd := findBox(moov, "trak", "mdia", "mdhd")
	at := 12
	if len(mdhd) > 0 && mdhd[0] == 1 {
		at = 20
	}
	if len(mdhd) < at+4 {
		return 0
	}
	return int64(binary.BigEndian.Uint32(mdhd[at:]))
}

// fields reads big-endian numbers in a row, remembering whether it ran out.
type fields struct {
	b     []byte
	short bool
}

func (f *fields) u32() uint32 {
	if len(f.b) < 4 {
		f.short = true
		return 0
	}
	v := binary.BigEndian.Uint32(f.b)
	f.b = f.b[4:]
	return v
}

// Flags that say which fields a tfhd or trun box holds.
const (
	tfhdBaseOffset      = 0x000001
	tfhdDescription     = 0x000002
	tfhdDuration        = 0x000008
	tfhdSize            = 0x000010
	tfhdFlags           = 0x000020
	tfhdBaseIsMoof      = 0x020000
	trunDataOffset      = 0x000001
	trunFirstFlags      = 0x000004
	trunSampleDuration  = 0x000100
	trunSampleSize      = 0x000200
	trunSampleFlags     = 0x000400
	trunSampleShowAfter = 0x000800
	trunSampleAll       = trunSampleDuration | trunSampleSize | trunSampleFlags | trunSampleShowAfter
	// Version 1 of a box, in the top byte of its flags.
	boxVersion1 = 1 << 24
)

// parseMoof reads a moof box at pos in its file. ffmpeg writes one track with one run of frames.
func parseMoof(moof []byte, pos int64) (fragment, error) {
	tfhd := fields{b: findBox(moof, "traf", "tfhd")}
	flags := tfhd.u32()
	f := fragment{pos: pos, track: tfhd.u32()}
	var base sample
	if flags&tfhdDescription != 0 {
		tfhd.u32()
	}
	if flags&tfhdDuration != 0 {
		base.duration = tfhd.u32()
	}
	if flags&tfhdSize != 0 {
		base.size = tfhd.u32()
	}
	if flags&tfhdFlags != 0 {
		base.flags = tfhd.u32()
	}

	tfdt := fields{b: findBox(moof, "traf", "tfdt")}
	if tfdt.u32()&boxVersion1 != 0 {
		f.decodeStart = int64(tfdt.u32()) << 32
	}
	f.decodeStart |= int64(tfdt.u32())

	trun := fields{b: findBox(moof, "traf", "trun")}
	runFlags := trun.u32()
	count := trun.u32()
	if flags&tfhdBaseOffset != 0 || flags&tfhdBaseIsMoof == 0 || runFlags&trunDataOffset == 0 ||
		count == 0 || int(count) > len(moof) {
		return f, fmt.Errorf("%w: fragment at %d", errBadFMP4, pos)
	}
	f.data = pos + int64(int32(trun.u32()))
	f.samples = slices.Repeat([]sample{base}, int(count))
	if runFlags&trunFirstFlags != 0 {
		f.samples[0].flags = trun.u32()
	}
	for i := range f.samples {
		s := &f.samples[i]
		if runFlags&trunSampleDuration != 0 {
			s.duration = trun.u32()
		}
		if runFlags&trunSampleSize != 0 {
			s.size = trun.u32()
		}
		if runFlags&trunSampleFlags != 0 {
			s.flags = trun.u32()
		}
		if runFlags&trunSampleShowAfter != 0 {
			s.offset = int32(trun.u32())
		}
	}
	if tfhd.short || tfdt.short || trun.short {
		return f, fmt.Errorf("%w: fragment at %d", errBadFMP4, pos)
	}
	return f, nil
}

// retime moves f onto the times of like, the fragment of the original it stands in for: the same
// decode start and duration, with each frame still shown when it was plus shift. next is when the
// fragment after like is shown. Encoders reorder frames by different amounts, so without this
// the copy's segment lengths would drift from the original's.
func retime(f, like fragment, shift, next int64) fragment {
	shown := f.showTimes()
	order := slices.Sorted(slices.Values(shown))
	decode := make([]int64, len(shown)+1)
	length := like.duration()
	// A film can end on frames held for longer than its last fragment lasts, or for no time.
	shownFor := max(next-like.showStart(), order[len(order)-1]-order[0]+1)
	for i, at := range order {
		decode[i] = like.decodeStart + (at-order[0])*length/shownFor
	}
	decode[len(shown)] = like.decodeStart + length
	out := f
	out.decodeStart = like.decodeStart
	out.samples = slices.Clone(f.samples)
	for i := range out.samples {
		out.samples[i].duration = uint32(decode[i+1] - decode[i])
		out.samples[i].offset = int32(shown[i] + shift - decode[i])
	}
	return out
}

// box wraps the parts in a box.
func box(kind string, parts ...[]byte) []byte {
	b := append(make([]byte, 4), kind...)
	for _, p := range parts {
		b = append(b, p...)
	}
	binary.BigEndian.PutUint32(b, uint32(len(b)))
	return b
}

func u32s(values ...uint32) []byte {
	b := make([]byte, 0, 4*len(values))
	for _, v := range values {
		b = binary.BigEndian.AppendUint32(b, v)
	}
	return b
}

// writeFragment writes f to w as fragment number sequence, taking its frames from src.
func writeFragment(w io.Writer, src io.ReaderAt, f fragment, sequence uint32) error {
	samples := make([]uint32, 0, 4*len(f.samples))
	var size int64
	for _, s := range f.samples {
		samples = append(samples, s.duration, s.size, s.flags, uint32(s.offset))
		size += int64(s.size)
	}
	moof := func(dataOffset uint32) []byte {
		return box("moof",
			box("mfhd", u32s(0, sequence)),
			box("traf",
				box("tfhd", u32s(tfhdBaseIsMoof, f.track)),
				box("tfdt", u32s(boxVersion1, uint32(f.decodeStart>>32), uint32(f.decodeStart))),
				box("trun", u32s(boxVersion1|trunDataOffset|trunSampleAll, uint32(len(f.samples)), dataOffset), u32s(samples...)),
			),
		)
	}
	// The offset counts from the moof's start to the first frame, past the mdat's 8-byte header.
	head := moof(uint32(len(moof(0)) + 8))
	head = append(head, u32s(uint32(size+8))...)
	head = append(head, "mdat"...)
	if _, err := w.Write(head); err != nil {
		return err
	}
	_, err := io.CopyN(w, io.NewSectionReader(src, f.data, size), size)
	return err
}
