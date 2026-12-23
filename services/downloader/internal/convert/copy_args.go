package convert

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// input names the bytes of the original's header and its fragments from next to end as one
// file, so ffmpeg reads a chunk without searching the whole film for it.
func (j *Copies) input(end int) string {
	part := func(from, to int64) string {
		return fmt.Sprintf("subfile,,start,%d,end,%d,,:%s", from, to, j.video)
	}
	all := j.original.fragments
	return "concat:" + part(0, int64(len(j.original.init))) + "|" + part(all[j.next].pos, all[end-1].end)
}

// missingMatrix returns the colour matrix to assume for an untagged original, or empty when it is
// tagged or ffmpeg's own guess is right.
func (j *Copies) missingMatrix(ctx context.Context) (string, error) {
	var out strings.Builder
	args := []string{"-v", "error", "-print_format", "json", "-select_streams", "v:0", "-show_entries", "stream=color_space,width,height", j.input(1)}
	if err := runProbe(ctx, j.c.limits, args, &out); err != nil {
		return "", err
	}
	var parsed struct {
		Streams []struct {
			ColorSpace string `json:"color_space"`
			Width      int    `json:"width"`
			Height     int    `json:"height"`
		} `json:"streams"`
	}
	if err := json.Unmarshal([]byte(out.String()), &parsed); err != nil {
		return "", fmt.Errorf("read ffprobe output: %w", err)
	}
	if len(parsed.Streams) == 0 {
		return "", ErrNoVideo
	}
	s := parsed.Streams[0]
	if (s.ColorSpace == "" || s.ColorSpace == "unknown") && (s.Width >= constants.UntaggedBT709MinWidth || s.Height >= constants.UntaggedBT709MinHeight) {
		return "bt709", nil
	}
	return "", nil
}

// args returns ffmpeg arguments that encode the original's fragments from next to end to one
// file per copy, with a keyframe where each fragment starts and nowhere else.
func (j *Copies) args(end int, chunks []string) []string {
	args := []string{"-nostdin", "-v", "error", "-y"}
	if j.toneMapsOnGPU() {
		args = append(args, "-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk")
	}
	// A frame shown just before a keyframe can be stored after it, so read one fragment more.
	args = append(args, "-copyts", "-i", j.input(min(end+1, len(j.original.fragments))))
	for _, graph := range j.filters(end) {
		args = append(args, "-filter_complex", graph)
	}

	var keyframes []string
	keyint := constants.CopyMinKeyint
	for i := j.next; i < end; i++ {
		f := j.original.fragments[i]
		// Rounded down, since the keyframe goes on the first frame at or after the time.
		us := f.showStart() * 1_000_000 / j.original.timescale
		keyframes = append(keyframes, fmt.Sprintf("%d.%06d", us/1_000_000, us%1_000_000))
		keyint = max(keyint, 2*len(f.samples))
	}
	timescale := strconv.FormatInt(j.original.timescale, 10)
	for i, k := range j.copies {
		rate, buffer := encoderRates(k)
		args = append(args, "-map", fmt.Sprintf("[v%d]", i))
		if j.quickSync() {
			preset := constants.QuickSyncH264Preset
			if k.HEVC {
				preset = constants.QuickSyncHEVCPreset
			}
			args = append(args, "-c:v", j.encoder(), "-preset", preset, "-forced_idr", "1")
		} else {
			args = append(args, "-c:v", j.encoder(), "-preset", constants.CopySoftwarePreset, "-forced-idr", "1", "-sc_threshold", "0")
		}
		// ffmpeg guesses the frame rate from each chunk alone, and the encoders put it and the level
		// it needs in the file's header, which has to be the same for every chunk.
		level := j.level(k)
		if k.HEVC {
			// Apple players only take HEVC in MP4 under the hvc1 tag. The colour tags and HDR10
			// metadata come from the original's frames.
			args = append(args, "-bsf:v", fmt.Sprintf("hevc_metadata=level=%d:tick_rate=%d/1000", level, j.milliFrameRate()),
				"-profile:v", "main10", "-tag:v", "hvc1")
		} else {
			args = append(args, "-level", strconv.Itoa(level), "-bsf:v", fmt.Sprintf("h264_metadata=level=%d:tick_rate=%d:fixed_frame_rate_flag=0", level, 2*j.original.timescale),
				"-profile:v", "high")
		}
		args = append(args,
			"-bf", constants.CopyBFrames, "-flags", "+cgop", "-g", strconv.Itoa(keyint),
			"-b:v", strconv.FormatInt(k.AverageBitrate, 10), "-maxrate", strconv.FormatInt(rate, 10), "-bufsize", strconv.FormatInt(buffer, 10),
		)
		if j.next > 0 {
			// Quick Sync counts in kilobytes, and zero would mean the encoder's default.
			args = append(args, "-rc_init_occupancy", strconv.FormatInt(max(constants.CopyMinRoomBits, int64(j.out[i].room)), 10))
		}
		args = append(args,
			"-force_key_frames", strings.Join(keyframes, ","),
			// Every frame keeps its exact time.
			"-fps_mode", "passthrough", "-enc_time_base", "1:"+timescale, "-video_track_timescale", timescale,
			"-map_metadata", "-1", "-map_chapters", "-1",
			"-movflags", constants.FragmentedMP4Movflags, "-f", "mp4", chunks[i],
		)
	}
	return args
}

// filters returns the filter graphs from the original's frames to one output per copy, v0 on.
func (j *Copies) filters(end int) []string {
	trim := fmt.Sprintf("trim=start_pts=%d", j.original.fragments[j.next].showStart())
	if end < len(j.original.fragments) {
		trim += fmt.Sprintf(":end_pts=%d", j.original.fragments[end].showStart())
	}
	// Only frames marked interlaced are changed, and one frame comes out for each one in.
	source := fmt.Sprintf("[0:v:0]settb=1/%d,%s,bwdif=mode=send_frame:deint=interlaced,", j.original.timescale, trim)
	if !j.hevc() {
		return []string{source + j.standardRange()}
	}
	// One graph per copy, since ffmpeg gives the HDR10 metadata of a graph to only one of its outputs.
	var graphs []string
	for i, k := range j.copies {
		graphs = append(graphs, fmt.Sprintf("%sscale=%d:%d,format=p010le,setsar=1[v%d]", source, k.Width, k.Height, i))
	}
	return graphs
}

// standardRange returns the filters to one standard range output per copy. The largest copy is
// scaled and tone-mapped from the original, and the smaller ones scaled from it.
func (j *Copies) standardRange() string {
	format := "yuv420p"
	if j.gpu.QuickSyncH264 {
		format = "nv12"
	}
	first := j.copies[0]
	var chain []string
	if first.ToneMap == ToneMapNone {
		scale := fmt.Sprintf("scale=%d:%d:out_color_matrix=bt709:out_range=tv", first.Width, first.Height)
		if j.matrix != "" {
			scale += ":in_color_matrix=" + j.matrix
		}
		chain = append(chain, scale, "format="+format)
	} else {
		transfer := "smpte2084"
		if first.ToneMap == ToneMapHLG {
			transfer = "arib-std-b67"
		}
		chain = append(chain, "setparams=color_primaries=bt2020:colorspace=bt2020nc:color_trc="+transfer)
		if j.toneMapsOnGPU() {
			chain = append(chain, fmt.Sprintf("libplacebo=w=%d:h=%d:%s:format=%s", first.Width, first.Height, constants.LibplaceboToneMap, format))
		} else {
			chain = append(chain, fmt.Sprintf("scale=%d:%d", first.Width, first.Height), constants.SoftwareToneMap, "format="+format)
		}
	}
	chain = append(chain, "setsar=1", "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709")
	graph := strings.Join(chain, ",")
	if len(j.copies) == 1 {
		return graph + "[v0]"
	}
	graph += fmt.Sprintf(",split=%d[v0]", len(j.copies))
	var scales string
	for i, k := range j.copies[1:] {
		graph += fmt.Sprintf("[s%d]", i+1)
		scales += fmt.Sprintf(";[s%d]scale=%d:%d,setsar=1[v%d]", i+1, k.Width, k.Height, i+1)
	}
	return graph + scales
}

// background wraps ffmpeg's arguments so it runs at the lowest CPU priority and is the first
// process the kernel kills at the memory limit. Both hold for every thread ffmpeg starts. The
// second exists only on Linux.
func background(args []string) (string, []string) {
	script := "echo " + constants.CopyOOMScoreAdj + " 2>/dev/null >/proc/self/oom_score_adj; exec nice -n " + constants.CopyNiceness + ` "$0" "$@"`
	return "sh", append([]string{"-c", script, constants.FFmpegBinary}, args...)
}

// milliFrameRate is the original's average frame rate, in frames per 1000 seconds.
func (j *Copies) milliFrameRate() int64 {
	var frames, ticks int64
	for _, f := range j.original.fragments {
		frames += int64(len(f.samples))
		ticks += f.duration()
	}
	return max(1, int64(math.Round(1000*float64(frames)*float64(j.original.timescale)/float64(max(1, ticks)))))
}

// level is the lowest level of copy k's codec that fits it at the original's fastest fragment.
func (j *Copies) level(k Copy) int {
	levels := constants.H264Levels
	size := int64((k.Width+15)/16) * int64((k.Height+15)/16)
	if k.HEVC {
		levels = constants.HEVCLevels
		size = int64(k.Width) * int64(k.Height)
	}
	all := j.original.fragments
	var perSecond float64
	for i, f := range all {
		// The last one can be a single frame, which says nothing about the rate.
		if d := f.duration(); d > 0 && (i < len(all)-1 || i == 0) {
			perSecond = max(perSecond, float64(int64(len(f.samples))*size*j.original.timescale)/float64(d))
		}
	}
	for _, l := range levels {
		if size <= l.FrameSize && perSecond <= float64(l.SizePerSecond) {
			return l.IDC
		}
	}
	return levels[len(levels)-1].IDC
}
