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
}

// add records the byte count at a moment and drops samples the window no longer needs. It
// keeps the newest sample at or before the window start, so the speed spans the full window.
func (m *meter) add(at time.Time, bytes uint64) {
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
// the caller. Time left needs a known total and a current speed.
func jobStats(m *meter, at time.Time, downloaded, total uint64) *cinemav1.DownloadJobStats {
	s := &cinemav1.DownloadJobStats{
		BytesPerSecond:        m.speed(),
		AverageBytesPerSecond: m.average(at, downloaded),
	}
	if total > 0 && s.BytesPerSecond > 0 {
		left := uint32(min((total-min(downloaded, total))/s.BytesPerSecond, math.MaxUint32))
		s.SecondsLeft = &left
	}
	return s
}
