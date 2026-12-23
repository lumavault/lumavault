package convert

import (
	"fmt"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// OverCapError marks a chunk the GPU spent more bits on than Copy's cap allows.
type OverCapError struct {
	Copy Copy
	// Peak is the rate it reached, in bits per second.
	Peak int64
}

func (e *OverCapError) Error() string {
	return fmt.Sprintf("%s breaks its rate cap: it peaks at %d bits per second, over %d", CopyFileName(e.Copy), e.Peak, e.Copy.MaxBitrate)
}

// copyOutput is how far one copy's file has got.
type copyOutput struct {
	init []byte
	size int64
	// room is how many bits the encoder may still spend at once where the file ends.
	room float64
	// recent are the frames of the last cap window, bits their size together, and peak the most
	// bits any window has held.
	recent     []sentFrame
	bits, peak int64
	// clock is the decode time where the file ends, counted from its start.
	clock int64
}

type sentFrame struct{ at, bits int64 }

// encoderRates are the peak rate and buffer that keep copy k under its cap over any window.
func encoderRates(k Copy) (rate, buffer int64) {
	return int64(constants.CopyPeakShare * float64(k.MaxBitrate)), int64(constants.CopyBufferShare * float64(k.MaxBitrate))
}

// spend follows the encoder's buffer through the frames of f, so the next chunk starts with only
// the room this one left and the cap holds across the join. It also measures the real peak.
func (o *copyOutput) spend(f fragment, k Copy, timescale int64) {
	rate, buffer := encoderRates(k)
	for _, s := range f.samples {
		bits := int64(s.size) * 8
		left := max(0, o.room-float64(bits))
		o.room = min(float64(buffer), left+float64(rate)*float64(s.duration)/float64(timescale))

		o.recent = append(o.recent, sentFrame{o.clock, bits})
		o.bits += bits
		for o.clock-o.recent[0].at >= constants.CopyCapSeconds*timescale {
			o.bits -= o.recent[0].bits
			o.recent = o.recent[1:]
		}
		o.peak = max(o.peak, o.bits)
		o.clock += int64(s.duration)
	}
}

// overCap reports whether any window so far holds more than copy k's cap allows.
func (o *copyOutput) overCap(k Copy) bool {
	return o.peak > constants.CopyCapSeconds*k.MaxBitrate
}
