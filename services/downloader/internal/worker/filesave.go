package worker

import (
	"os"
	"slices"
	"sync"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// fileSave is how far one file of a title in the copy queue is through its save: a quality copy, or
// an upgrade's original, which counts its video and audio files as one.
type fileSave struct {
	// kind is unspecified for an original.
	kind  cinemav1.CopyKind
	total uint64

	mu sync.Mutex
	// pass is set while the file is hashed or uploaded, and nil while it waits and once it is stored.
	pass *saving
	// started is when pass began or went on, zero while it is paused.
	started time.Time
	// took is the time spent in passes so far, without the current one since started.
	took   time.Duration
	stored bool
}

func newFileSave(kind cinemav1.CopyKind, paths ...string) *fileSave {
	f := &fileSave{kind: kind}
	for _, p := range paths {
		// A file that cannot be read fails the save itself.
		if info, err := os.Stat(p); err == nil {
			f.total += uint64(info.Size())
		}
	}
	return f
}

// start begins a pass over the file, from zero.
func (f *fileSave) start(phase cinemav1.SavingPhase) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.end(false)
	f.pass, f.started = &saving{phase: phase, total: f.total}, time.Now()
}

// tookMs is how long the passes took so far.
func (f *fileSave) tookMs() uint32 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return uint32(f.took.Milliseconds())
}

// wait ends the current pass, if any, and shows the file as waiting for its turn.
func (f *fileSave) wait() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.end(false)
}

// finish ends the current pass and shows the file as stored.
func (f *fileSave) finish() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.end(true)
}

// end is wait and finish for callers that hold mu.
func (f *fileSave) end(stored bool) {
	f.stopClock()
	f.pass, f.stored = nil, stored
}

// stopClock counts the time since started. Callers hold mu.
func (f *fileSave) stopClock() {
	if !f.started.IsZero() {
		f.took += time.Since(f.started)
		f.started = time.Time{}
	}
}

// pause shows the file as waiting until resume, and keeps the pass's bytes.
func (f *fileSave) pause() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopClock()
}

// resume goes on with a paused pass. Its speed starts over, since the wait would drag it down.
func (f *fileSave) resume() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.pass != nil && f.started.IsZero() {
		f.pass.meter, f.started = meter{}, time.Now()
	}
}

// add counts bytes hashed or stored in the current pass. A negative count takes back those of an
// upload that starts again.
func (f *fileSave) add(bytes int64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.pass != nil {
		f.pass.done = uint64(max(0, int64(f.pass.done)+bytes))
	}
}

// status is what the queue's status says of the file. Each call adds a sample to its speed.
func (f *fileSave) status() *cinemav1.CopyQueueFile {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := &cinemav1.CopyQueueFile{Kind: f.kind}
	if f.kind != cinemav1.CopyKind_COPY_KIND_UNSPECIFIED {
		s.State = madeState
	}
	switch p := f.pass; {
	case p != nil && !f.started.IsZero():
		p.meter.add(time.Now(), p.done)
		s.State = &cinemav1.CopyQueueFile_Saving{Saving: savingProgress(&p.meter, p.phase, p.done, p.total)}
	case f.stored:
		s.State = &cinemav1.CopyQueueFile_StoredInMs{StoredInMs: uint32(f.took.Milliseconds())}
	}
	return s
}

// startSaving shows e as storing its finished copies, after the files of an upgrade's original.
// Copies stored since e last did something else stay listed.
func (q *copyQueue) startSaving(e *copyEntry, original []string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if e.state != copySaving {
		e.files = nil
		if len(original) > 0 {
			e.files = append(e.files, newFileSave(cinemav1.CopyKind_COPY_KIND_UNSPECIFIED, original...))
		}
		for _, c := range e.Copies {
			if c.File != "" {
				e.files = append(e.files, newFileSave(c.Kind, e.path(c.File)))
			}
		}
	}
	e.show(copySaving, convert.CopyStats{})
	q.signal()
}

// file is the listed file of this kind, or nil.
func (e *copyEntry) file(kind cinemav1.CopyKind) *fileSave {
	i := slices.IndexFunc(e.files, func(f *fileSave) bool { return f.kind == kind })
	if i < 0 {
		return nil
	}
	return e.files[i]
}

// dropFile takes a copy that will not be stored off the list. One that gets another try is back at
// the next show.
func (q *copyQueue) dropFile(e *copyEntry, kind cinemav1.CopyKind) {
	q.mu.Lock()
	defer q.mu.Unlock()
	e.files = slices.DeleteFunc(e.files, func(f *fileSave) bool { return f.kind == kind })
	e.rows = slices.DeleteFunc(e.rows, func(f *cinemav1.CopyQueueFile) bool { return f.GetKind() == kind })
}
