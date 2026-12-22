package constants

import "time"

// Stalled ffmpeg and ffprobe runs, so one hung conversion cannot hold the conversion slot.
const (
	// ffmpeg is stopped when its progress output stops moving for this long.
	FFmpegStallTimeout = 2 * time.Minute
	// Once ffmpeg reaches the end of the source it may go quiet while it finishes the file, so it
	// gets FFmpegEndBase plus FFmpegEndPerGiB for each GiB written instead.
	FFmpegEndBase   = 2 * time.Minute
	FFmpegEndPerGiB = time.Minute
	// ffmpeg counts as at the end once its output time is within this fraction of the source.
	FFmpegEndFraction = 0.99
	// ffprobe prints no progress, so each run gets a flat cap. The probe of a converted video
	// piece gets the end-of-source time above instead.
	FFprobeTimeout = 30 * time.Second
)

// Stalled chunk uploads. A chunk PUT that sends no bytes and gets no reply for
// ChunkStallTimeout is cancelled and sent again after each delay in ChunkRetryDelays.
const ChunkStallTimeout = 30 * time.Second

var ChunkRetryDelays = []time.Duration{2 * time.Second, 4 * time.Second, 8 * time.Second}
