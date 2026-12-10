package constants

import "time"

// Play now relay resource limits, so many viewers or a misbehaving player cannot exhaust the NAS.
const (
	// Closes keep-alive connections no player has used for this long. Players fetch a segment
	// every few seconds, so only abandoned ones hit it.
	RelayIdleTimeout = 2 * time.Minute
	// Default cap on HLS segment, init, and subtitle requests running ffmpeg at once.
	RelayFFmpegLimit = 4
	// A request waits this long for a free ffmpeg slot, then gets 503.
	RelaySlotWait = 10 * time.Second
	// Retry-After on that 503. Players retry segment loads, so short bursts still play.
	RelayBusyRetryAfter = time.Second
	// Sending one HLS part may take this long, so a player that stops reading frees its slot.
	RelayWriteTimeout = time.Minute
)
