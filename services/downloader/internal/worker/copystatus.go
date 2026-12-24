package worker

import (
	"slices"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// copyView is what the status shows of an entry, guarded by the queue's mu. It has its own list of
// kinds, since the runner changes Copies without mu.
type copyView struct {
	state copyState
	// kinds are the copies state is about, and laterKinds those that come after.
	kinds, laterKinds []cinemav1.CopyKind
	// stats is how far the current encode is, zero outside one.
	stats convert.CopyStats
}

// show sets what the status shows of e, and the step of its open job. Callers hold mu and are the one
// that may change Copies now.
func (e *copyEntry) show(s copyState, stats convert.CopyStats) {
	start := 0
	if e.Upgrade != nil {
		// Those made already wait for the finish, which stores all of them together.
		start = slices.IndexFunc(e.Copies, func(c queuedCopy) bool { return c.File == "" })
	}
	now, later := e.Copies, []queuedCopy(nil)
	if start >= 0 && len(e.Copies) > 0 {
		now = firstRun(e.Copies[start:])
		later = e.Copies[start+len(now):]
	}
	e.copyView = copyView{state: s, kinds: kindsOf(now), laterKinds: kindsOf(later), stats: stats}
	e.showStep()
}

// showStep sets the step of e's open job, if any, to whether its copies are encoded now or wait. The
// job sets its Saving step itself. Callers hold mu.
func (e *copyEntry) showStep() {
	switch {
	case e.lease == nil:
	case e.state == copyEncoding:
		e.lease.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_COPYING)
	case e.state == copyWaiting:
		e.lease.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_COPIES)
	}
}

func kindsOf(copies []queuedCopy) []cinemav1.CopyKind {
	kinds := make([]cinemav1.CopyKind, len(copies))
	for i, c := range copies {
		kinds[i] = c.Kind
	}
	return kinds
}

// status lists the titles in the queue in the order their copies are made, which is new titles first.
// A new title joins once its job has finished.
func (q *copyQueue) status() []*cinemav1.CopyQueueEntry {
	q.mu.Lock()
	defer q.mu.Unlock()
	var titles, upgrades []*cinemav1.CopyQueueEntry
	for _, e := range q.entries {
		s := &cinemav1.CopyQueueEntry{JobId: e.JobID, Step: copySteps[e.state], Kinds: e.kinds, LaterKinds: e.laterKinds}
		if e.stats.Length > 0 {
			p := copyProgress(cinemav1.CopyKind_COPY_KIND_UNSPECIFIED, e.stats)
			s.Percent, s.SecondsLeft = &p.Percent, p.SecondsLeft
		}
		if e.state == copySaving {
			for _, f := range e.files {
				s.Files = append(s.Files, f.status())
			}
		}
		switch {
		case e.Upgrade != nil:
			upgrades = append(upgrades, s)
		case e.ready:
			titles = append(titles, s)
		}
	}
	return append(titles, upgrades...)
}

var copySteps = map[copyState]cinemav1.CopyQueueStep{
	copyWaiting:  cinemav1.CopyQueueStep_COPY_QUEUE_STEP_WAITING,
	copyEncoding: cinemav1.CopyQueueStep_COPY_QUEUE_STEP_ENCODING,
	copySaving:   cinemav1.CopyQueueStep_COPY_QUEUE_STEP_SAVING,
}
