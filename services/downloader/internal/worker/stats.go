package worker

import (
	"math"
	"slices"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
)

// sample is a job's byte count at one moment.
type sample struct {
	at    time.Time
	bytes uint64
}

// meter measures one candidate's speed from its own byte count, sampled once per check.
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
	if speed := m.etaSpeed(); total > 0 && speed >= 1 {
		left := uint32(min(math.Round(float64(total-min(downloaded, total))/speed), math.MaxUint32))
		s.SecondsLeft = &left
	}
	return s
}
