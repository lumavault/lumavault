package worker

import (
	"slices"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// copyView is what the status shows of an entry, guarded by the queue's mu.
type copyView struct {
	state copyState
	// rows are the title's copies as they were at the last show, since the runner changes the entry
	// without mu. A save's own files are more recent.
	rows []*cinemav1.CopyQueueFile
}

// show sets what the status shows of e, and the step of its open job. stats is how far the current
// encode is, zero outside one. Callers hold mu and are the one that may change e now.
func (e *copyEntry) show(s copyState, stats convert.CopyStats) {
	var rows []*cinemav1.CopyQueueFile
	for _, c := range e.Stored {
		rows = append(rows, &cinemav1.CopyQueueFile{Kind: c.Kind, State: &cinemav1.CopyQueueFile_StoredInMs{StoredInMs: c.TookMs}})
	}
	encoding := 0
	if stats.Length > 0 {
		encoding = len(e.nextRun())
	}
	for _, c := range e.Copies {
		row := &cinemav1.CopyQueueFile{Kind: c.Kind}
		switch {
		case c.File != "":
			row.State = madeState
		case encoding > 0:
			// The copies not made yet begin with the current run's.
			encoding--
			p := copyProgress(c.Kind, stats)
			row.State = &cinemav1.CopyQueueFile_Encoding{Encoding: &cinemav1.CopyEncoding{Percent: p.Percent, SecondsLeft: p.SecondsLeft}}
		}
		rows = append(rows, row)
	}
	e.copyView = copyView{state: s, rows: rows}
	e.showStep()
}

var madeState = &cinemav1.CopyQueueFile_Made{Made: &cinemav1.CopyMade{}}

// status lists e's files: the original of an upgrade being saved, then every copy. Callers hold mu.
func (e *copyEntry) status() []*cinemav1.CopyQueueFile {
	if e.state != copySaving {
		return slices.Clone(e.rows)
	}
	var files []*cinemav1.CopyQueueFile
	if original := e.file(cinemav1.CopyKind_COPY_KIND_UNSPECIFIED); original != nil {
		files = append(files, original.status())
	}
	for _, row := range e.rows {
		if f := e.file(row.GetKind()); f != nil {
			row = f.status()
		}
		files = append(files, row)
	}
	return files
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
		s := &cinemav1.CopyQueueEntry{JobId: e.JobID, Step: copySteps[e.state], Files: e.status()}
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
