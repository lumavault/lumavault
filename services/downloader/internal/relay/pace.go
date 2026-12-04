package relay

import (
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Serves reports whether jobs of mode watch from the relay while they download: Play now and
// Wait for quality.
func Serves(mode cinemav1.RequestMode) bool {
	return mode == cinemav1.RequestMode_REQUEST_MODE_ASAP || mode == cinemav1.RequestMode_REQUEST_MODE_WAIT_FOR_QUALITY
}

type paceSample struct {
	at    time.Time
	bytes int64
}

// pace measures a served file's download rate over the last constants.RelayRateWindow.
type pace struct {
	samples []paceSample
}

// add records how many bytes of the file are on disk at a moment. It keeps the newest sample
// at least a window old as the baseline and drops older ones.
func (p *pace) add(at time.Time, bytes int64) {
	p.samples = append(p.samples, paceSample{at: at, bytes: bytes})
	edge := at.Add(-constants.RelayRateWindow)
	cut := 0
	for i := 1; i < len(p.samples) && !p.samples[i].at.After(edge); i++ {
		cut = i
	}
	p.samples = p.samples[cut:]
}

// staysAhead reports whether playing a file of size bytes and the given duration from now on
// should never catch up with its download: it is complete, or the time left to download at
// the measured rate, times constants.RelayStayAheadMargin, is under the duration. It is false
// until a full window has been measured, and when the duration is unknown.
func (p *pace) staysAhead(size int64, duration time.Duration) bool {
	if len(p.samples) == 0 {
		return false
	}
	first, last := p.samples[0], p.samples[len(p.samples)-1]
	if last.bytes >= size {
		return true
	}
	span := last.at.Sub(first.at)
	if span < constants.RelayRateWindow || duration <= 0 || last.bytes <= first.bytes {
		return false
	}
	rate := float64(last.bytes-first.bytes) / span.Seconds()
	left := float64(size-last.bytes) / rate
	return left*constants.RelayStayAheadMargin < duration.Seconds()
}
