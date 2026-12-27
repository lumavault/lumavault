package worker

import (
	"math"
	"slices"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// sample is a growing count at one moment: a job's bytes, or the microseconds of source its
// conversion has written.
type sample struct {
	at    time.Time
	bytes uint64
}

// meter measures a rate from a growing count, sampled once per check: one candidate's speed from
// its own byte count, or a conversion's speed through the source.
type meter struct {
	// samples span the last speed window, oldest first.
	samples []sample
	// firstByte is when the candidate's first data arrived, zero until then.
	firstByte time.Time
	// smoothed is an exponentially weighted byte rate, and weight is how much of it real samples
	// fill so far. Dividing one by the other keeps the first minute from reading low.
	smoothed, weight float64
}

// add records the byte count at a moment and drops samples the window no longer needs. It
// keeps the newest sample at or before the window start, so the speed spans the full window.
func (m *meter) add(at time.Time, bytes uint64) {
	if n := len(m.samples); n > 0 {
		m.smooth(m.samples[n-1], sample{at: at, bytes: bytes})
	}
	m.samples = append(m.samples, sample{at: at, bytes: bytes})
	cut := 0
	for cut < len(m.samples)-1 && at.Sub(m.samples[cut+1].at) >= speedWindow {
		cut++
	}
	m.samples = slices.Delete(m.samples, 0, cut)
}

// speed is the byte rate across the window, 0 until two samples exist.
func (m *meter) speed() uint64 {
	if len(m.samples) < 2 {
		return 0
	}
	first, last := m.samples[0], m.samples[len(m.samples)-1]
	secs := last.at.Sub(first.at).Seconds()
	if secs <= 0 || last.bytes < first.bytes {
		return 0
	}
	return uint64(float64(last.bytes-first.bytes) / secs)
}

// smooth folds the rate between two samples into the smoothed rate, weighted by the time
// between them.
func (m *meter) smooth(prev, cur sample) {
	secs := cur.at.Sub(prev.at).Seconds()
	if secs <= 0 || cur.bytes < prev.bytes {
		return
	}
	rate := float64(cur.bytes-prev.bytes) / secs
	keep := math.Exp(-secs / etaTimeConstant.Seconds())
	m.smoothed = keep*m.smoothed + (1-keep)*rate
	m.weight = keep*m.weight + (1 - keep)
}

// etaSpeed is the smoothed byte rate that time left divides by, 0 until two samples exist.
func (m *meter) etaSpeed() float64 {
	if m.weight == 0 {
		return 0
	}
	return m.smoothed / m.weight
}

// average is the byte rate since the first byte. A span under the floor counts as the floor,
// so bytes that arrived in one burst do not read as a huge speed.
func (m *meter) average(at time.Time, bytes uint64) uint64 {
	if m.firstByte.IsZero() {
		return 0
	}
	span := max(at.Sub(m.firstByte), minAverageSpan)
	return uint64(float64(bytes) / span.Seconds())
}

// jobStats builds a report's speeds from the meter and the byte counts, leaving the swarm for
// the caller. Time left needs a known total and a smoothed speed above zero, and uses the
// smoothed speed rather than the window's so it does not jump with each torrent piece.
func jobStats(m *meter, at time.Time, downloaded, total uint64) *cinemav1.DownloadJobStats {
	s := &cinemav1.DownloadJobStats{
		BytesPerSecond:        m.speed(),
		AverageBytesPerSecond: m.average(at, downloaded),
	}
	s.SecondsLeft = secondsLeft(m, downloaded, total)
	return s
}

// conversionProgress is how far a conversion step is through work of known length, with time
// left from the same smoothed speed as downloads, counted in source microseconds.
func conversionProgress(m *meter, done, length time.Duration) *cinemav1.ConversionProgress {
	d, total := uint64(min(done, length).Microseconds()), uint64(length.Microseconds())
	return &cinemav1.ConversionProgress{
		Percent:     uint32(d * 100 / total),
		SecondsLeft: secondsLeft(m, d, total),
	}
}

// savingProgress is how far a saving pass is through the job's files, with time left from the
// same smoothed speed as downloads.
func savingProgress(m *meter, phase cinemav1.SavingPhase, done, total uint64) *cinemav1.SavingProgress {
	return &cinemav1.SavingProgress{
		Phase: phase, DoneBytes: min(done, total), TotalBytes: total,
		BytesPerSecond: m.speed(), SecondsLeft: secondsLeft(m, done, total),
	}
}

// copyProgress is how far a job's copies are, reported under kind. Time left goes by the speed so
// far without the waits for a slot, since a chunk takes minutes. It is unset without a Took.
func copyProgress(kind cinemav1.CopyKind, s convert.CopyStats) *cinemav1.CopyProgress {
	p := &cinemav1.CopyProgress{Kind: kind}
	if s.Length <= 0 || s.Done <= 0 {
		return p
	}
	p.Percent = uint32(100 * min(s.Done, s.Length) / s.Length)
	if s.Took <= 0 {
		return p
	}
	left := uint32(math.Round((s.Length - min(s.Done, s.Length)).Seconds() * s.Took.Seconds() / s.Done.Seconds()))
	p.SecondsLeft = &left
	return p
}

// secondsLeft is the time to go from done to total at the meter's smoothed speed, or nil when the
// total is unknown or the speed is still zero.
func secondsLeft(m *meter, done, total uint64) *uint32 {
	speed := m.etaSpeed()
	if total == 0 || speed < 1 {
		return nil
	}
	left := uint32(min(math.Round(float64(total-min(done, total))/speed), math.MaxUint32))
	return &left
}
