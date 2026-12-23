package constants

import "time"

// Quality copies: smaller H.264 and HEVC versions of a converted video. Their sizes and rates come from
// the API's plan.
const (
	// A copy is encoded in chunks of at least this much film, so other work can go in between.
	CopyChunkLength = 5 * time.Minute
	// The plan caps a copy's rate over any window of this many seconds. An encoder may spend its
	// peak rate for that long plus one full buffer, so with these shares of the cap the two add up
	// to exactly it.
	CopyCapSeconds  = 2
	CopyPeakShare   = 0.75
	CopyBufferShare = 0.5
	// The least buffer room a chunk is told it may start with.
	CopyMinRoomBits = 8000
	CopyBFrames     = "3"
	CopyFilePerm    = 0o600
	// Longest run of frames without a keyframe. Every fragment starts with a forced one, so this
	// only has to be longer than any fragment, and grows for a video with longer ones.
	CopyMinKeyint = 600
	// The user chose these: Quick Sync on the GPU, and x264 without one for H.264 only. HEVC looked
	// the same at medium as at veryslow and is faster.
	QuickSyncH264Encoder = "h264_qsv"
	QuickSyncH264Preset  = "veryslow"
	QuickSyncHEVCEncoder = "hevc_qsv"
	QuickSyncHEVCPreset  = "medium"
	CopySoftwareEncoder  = "libx264"
	CopySoftwarePreset   = "medium"
	// Ticks per second of the clock Quick Sync keeps frame times in.
	QuickSyncTimescale = 90000
	// A video this wide or this tall with no colour matrix tag is taken as BT.709, the HD standard.
	// ffmpeg would take it as BT.601. Wide films are cropped, so their height alone looks like SD.
	UntaggedBT709MinWidth  = 1280
	UntaggedBT709MinHeight = 720
	// Lowest CPU priority, and first in line when the memory limit is hit.
	CopyNiceness    = "19"
	CopyOOMScoreAdj = "1000"
)

// The copy queue: converted videos whose copies are still to be made.
const (
	// Holds one folder per title in the temp folder, and survives a restart. No job ID is this name,
	// so no job folder beside it can be.
	CopyQueueDirName   = "copies"
	CopyEntryName      = "entry.json"
	CopyQueueVideoName = "video" + ConvertedExt
	// Empty file in an upgrade's folder, written when its job went back to the API.
	CopyParkedName = "parked"
	// The most scratch space queued videos and their copies may take together. A title over it
	// finishes without copies, unless the queue is empty.
	CopyQueueBudgetBytes = 200 << 30
	// A title whose encode was cut short by a crash or kill this many times is dropped, in case it
	// is the cause.
	CopyMaxLostRuns = 3
	// ffmpeg errors after which a title's copies are marked failed.
	CopyMaxErrors = 3
	// The API stops counting a finished title's copies as on their way after this long,
	// PENDING_COPIES_MS in apps/api/src/routers/cinema-sources/constants.ts. An upgrade waits as
	// long for its copies, and its files as long for the API to hand its job out again.
	CopyMaxAge = 7 * 24 * time.Hour
	// An upgrade uploads a file again before finishing once it was stored this long ago. The API
	// refuses files stored over 36 hours before the finish. It outlasts the 24 hours a copy may wait
	// for room, since the API could refuse the video the second time and end the job.
	UpgradeUploadMaxAge = 30 * time.Hour
	// How long an upgrade's ticket for a copy is used for more tries at its upload. The API makes
	// tickets that last 24 hours, and an upload may start late in that time.
	CopyTicketMaxAge = 12 * time.Hour
	// Failed tries at saving an upgrade before its job goes back to the API to start over. It is
	// about a day at the longest pause between them.
	UpgradeSaveMaxTries = 150
)

// CodecLevel is one level of a video codec and the largest frame it allows, by itself and as the sum
// of a second's frames. H.264 counts in 16x16 blocks and HEVC in pixels.
type CodecLevel struct {
	IDC                      int
	FrameSize, SizePerSecond int64
}

// H264Levels are the levels an H.264 copy may have, lowest first, from table A-1 of its standard.
var H264Levels = []CodecLevel{
	{30, 1620, 40_500}, {31, 3600, 108_000}, {32, 5120, 216_000}, {40, 8192, 245_760}, {42, 8704, 522_240},
	{50, 22_080, 589_824}, {51, 36_864, 983_040}, {52, 36_864, 2_073_600},
}

// HEVCLevels are the levels an HEVC copy may have, lowest first, from tables A.8 and A.9 of its
// standard. Each one's bit rate limit is above the peak rate the encoder gets for copies of its size,
// CopyPeakShare of the planned cap.
var HEVCLevels = []CodecLevel{
	{93, 983_040, 33_177_600}, {120, 2_228_224, 66_846_720}, {123, 2_228_224, 133_693_440},
	{150, 8_912_896, 267_386_880}, {153, 8_912_896, 534_773_760}, {156, 8_912_896, 1_069_547_520},
}

// Tone-maps from HDR to BT.709, both with the hable curve. The user chose libplacebo by eye.
const (
	LibplaceboToneMap = "colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv:apply_dolbyvision=0:tonemapping=hable"
	SoftwareToneMap   = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv"
)
