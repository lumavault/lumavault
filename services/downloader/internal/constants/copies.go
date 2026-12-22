package constants

import "time"

// Quality copies: smaller H.264 versions of a converted video. Their sizes and rates come from
// the API's plan.
const (
	// A copy is encoded in chunks of at least this much film, so other work can go in between.
	CopyChunkLength = 5 * time.Minute
	// The plan caps a copy's rate over any 2 seconds. An encoder may spend its peak rate for those
	// 2 seconds plus one full buffer, so with these shares of the cap the two add up to exactly it.
	CopyPeakShare   = 0.75
	CopyBufferShare = 0.5
	// The least buffer room a chunk is told it may start with.
	CopyMinRoomBits = 8000
	CopyBFrames     = "3"
	CopyFilePerm    = 0o600
	// Longest run of frames without a keyframe. Every fragment starts with a forced one, so this
	// only has to be longer than any fragment, and grows for a video with longer ones.
	CopyMinKeyint = 600
	// The user chose these two by eye: Quick Sync on the GPU, and x264 without one.
	QuickSyncH264Encoder = "h264_qsv"
	QuickSyncPreset      = "veryslow"
	CopySoftwarePreset   = "medium"
	// Ticks per second of the clock Quick Sync keeps frame times in.
	QuickSyncTimescale = 90000
	// A video this tall with no colour matrix tag is taken as BT.709, as players do. ffmpeg would
	// take it as BT.601.
	UntaggedBT709MinHeight = 720
	// Lowest CPU priority, and first in line when the memory limit is hit.
	CopyNiceness    = "19"
	CopyOOMScoreAdj = "1000"
)

// Tone-maps from HDR to BT.709, both with the hable curve. The user chose libplacebo by eye.
const (
	LibplaceboToneMap = "colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv:apply_dolbyvision=0:tonemapping=hable"
	SoftwareToneMap   = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv"
)
