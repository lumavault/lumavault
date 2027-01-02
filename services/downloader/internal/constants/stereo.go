package constants

import "time"

// Stereo fallbacks: two-channel AAC versions of stored surround tracks, made while the downloader
// has nothing else to do.
const (
	// Holds the track in hand in the temp folder. No job ID is this name.
	StereoDirName  = "stereo"
	StereoFileName = "stereo" + ConvertedExt
	// How often the API is asked again once no track waits.
	StereoPollInterval = time.Minute
	// ffmpeg fails after which a track is given up for good: the whole track was read, so a failure
	// is the track's.
	StereoMaxErrors = 3
	// The same for a track whose stored object cannot be read, or on which ffmpeg hung or was killed.
	// The machine may be what is broken, so these tries span about an hour at the pauses between them.
	StereoMaxDoubtfulErrors = 10
)

// StereoDownmix mixes any surround layout down to stereo. ffmpeg keeps the centre channel, where the
// dialogue is, in both sides, at -3 dB or the level a Dolby track names itself. The channels can then
// add up to three times full scale, so the limiter turns those peaks down to just under it, with room
// for what AAC overshoots. Turning the whole mix down instead would make dialogue 8 to 10 dB quieter.
// async fills gaps of 10 ms or more with silence, and latency takes out the limiter's own delay.
// Without both the limiter shifts the sound of some tracks by up to 16 ms.
const StereoDownmix = "aresample=async=1:min_hard_comp=0.01:ochl=stereo,alimiter=limit=0.9:level=0:latency=1"
