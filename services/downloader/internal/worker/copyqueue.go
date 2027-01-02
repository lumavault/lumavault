package worker

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
)

// queuedCopy is one copy still to be made or added.
type queuedCopy struct {
	Kind cinemav1.CopyKind
	Copy convert.Copy
	// File is the finished copy's name in the entry's folder, empty until it is encoded.
	File string
}

// storedCopy is a copy a new title already has in the library.
type storedCopy struct {
	Kind cinemav1.CopyKind
	// TookMs is how long hashing and uploading it took.
	TookMs uint32
}

// copyEntry is one job's video waiting for its copies: a new title's, whose job has finished, or an
// upgrade's, whose job stays open until they are made. The exported fields are saved in its folder,
// so a restart can carry on. Only the queue's runner changes them once it is ready.
type copyEntry struct {
	JobID string
	// LeaseToken is the one a new title's job finished under, which the copy calls need.
	LeaseToken string
	// Name is the file's name in the library, for the logs.
	Name     string
	QueuedAt time.Time
	// Bytes is the most scratch space the entry takes at once, with copies at their peak rate: a new
	// title's video and largest run, since each run's copies are added and deleted before the next,
	// or an upgrade's files and all its copies, which it adds together at its finish.
	Bytes uint64
	// Copies are those left, in the order the API planned them.
	Copies []queuedCopy
	// Stored are a new title's copies already added, for the status. An upgrade stores all of its
	// copies together at its finish, so it has none.
	Stored []storedCopy
	// Runs counts encodes started and not ended by the downloader itself, which means it crashed
	// or was killed.
	Runs   int
	Errors int
	// Upgrade is what an upgrade or re-download needs to finish its job, nil for a new title.
	Upgrade *upgradeJob

	dir string
	// release gives back the scratch space its copies have yet to fill. Calling it again does
	// nothing.
	release func()
	// ready is guarded by the queue's mu. An entry is ready while the runner may work on it: a new
	// title once its job finished, an upgrade until its copies are made or given up.
	ready bool
	// files are those of the latest save, one for each progress bar. The list is guarded by the queue's
	// mu, and only whoever saves e changes it.
	files []*fileSave
	copyView
	upgradeState
}

// copyState is what an entry is doing now.
type copyState int

const (
	copyWaiting copyState = iota
	copyEncoding
	copySaving
)

func (e *copyEntry) videoPath() string {
	return filepath.Join(e.dir, constants.CopyQueueVideoName)
}

// encoded reports whether every copy left is a finished file.
func (e *copyEntry) encoded() bool {
	return !slices.ContainsFunc(e.Copies, func(c queuedCopy) bool { return c.File == "" })
}

// nextRun is the part of Copies the next ffmpeg run makes, empty when every copy is made.
func (e *copyEntry) nextRun() []queuedCopy {
	start := slices.IndexFunc(e.Copies, func(c queuedCopy) bool { return c.File == "" })
	if start < 0 {
		return nil
	}
	return firstRun(e.Copies[start:])
}

// firstRun is the part of left, which is not empty, that one ffmpeg run makes: every H.264 copy, or
// every HEVC one.
func firstRun(left []queuedCopy) []queuedCopy {
	end := slices.IndexFunc(left, func(c queuedCopy) bool { return c.Copy.HEVC != left[0].Copy.HEVC })
	if end < 0 {
		end = len(left)
	}
	return left[:end]
}

// dropCopies takes gone out of Copies. It makes a new slice, since gone is often part of the old one.
func (e *copyEntry) dropCopies(gone []queuedCopy) {
	var left []queuedCopy
	for _, c := range e.Copies {
		if !slices.ContainsFunc(gone, func(g queuedCopy) bool { return g.Kind == c.Kind }) {
			left = append(left, c)
		}
	}
	e.Copies = left
}

// save writes the entry to its folder, whole or not at all.
func (e *copyEntry) save() error {
	raw, err := json.Marshal(e)
	if err != nil {
		return err
	}
	path := filepath.Join(e.dir, constants.CopyEntryName)
	if err := os.WriteFile(path+".new", raw, constants.CopyFilePerm); err != nil {
		return err
	}
	return os.Rename(path+".new", path)
}

// copyQueue holds the titles whose copies are still to be made, in the order they are tried. Each
// has a folder under dir with its video, its saved entry and the copies made so far. Only new titles
// count toward budget, so queued upgrades never cost them their copies.
type copyQueue struct {
	dir    string
	budget uint64
	log    *slog.Logger

	mu      sync.Mutex
	entries []*copyEntry
	// resting is set while the new titles' runner waits before another try.
	resting bool
	// changed is closed and replaced whenever a runner may have something new to do.
	changed chan struct{}
}

func newCopyQueue(dir string, log *slog.Logger) *copyQueue {
	return &copyQueue{dir: dir, budget: constants.CopyQueueBudgetBytes, log: log, changed: make(chan struct{})}
}

// signal wakes everyone waiting on changed. Callers hold mu.
func (q *copyQueue) signal() {
	close(q.changed)
	q.changed = make(chan struct{})
}

// load reads the entries an earlier run left, oldest first, and deletes the folders it cannot
// carry on with. Call it once, before any job runs.
func (q *copyQueue) load(disk *tempdisk.Disk) {
	folders, err := os.ReadDir(q.dir)
	if err != nil && !os.IsNotExist(err) {
		q.log.Warn("could not read the copy queue", "dir", q.dir, "err", err)
	}
	for _, f := range folders {
		dir := filepath.Join(q.dir, f.Name())
		e := &copyEntry{dir: dir, ready: true}
		raw, err := os.ReadFile(filepath.Join(dir, constants.CopyEntryName))
		if err == nil {
			err = json.Unmarshal(raw, e)
		}
		log := q.log.With("folder", f.Name(), "file", e.Name)
		switch {
		case err != nil:
			log.Warn("dropping a queued title that cannot be read", "err", err)
		case e.Upgrade == nil && !e.encoded() && e.Runs >= constants.CopyMaxLostRuns:
			log.Warn("dropping a title's copies, their encode was lost too often", "lost_runs", e.Runs)
		default:
			if e.Upgrade != nil {
				e.loadUpgrade(log)
			}
			e.release = disk.Hold(dir, e.Bytes)
			if e.encoded() {
				e.release()
			}
			q.mu.Lock()
			e.show(copyWaiting, convert.CopyStats{})
			q.entries = append(q.entries, e)
			q.mu.Unlock()
			if e.Upgrade != nil {
				q.park(e, constants.CopyMaxAge)
			}
			log.Info("copies resumed", "copies", len(e.Copies), "encoded", e.encoded(), "lost_runs", e.Runs, "errors", e.Errors)
			continue
		}
		q.deleteFolder(dir)
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	slices.SortFunc(q.entries, func(a, b *copyEntry) int { return a.QueuedAt.Compare(b.QueuedAt) })
}

// take moves a job's video, and the other files it still needs, into the queue and saves e there. It
// returns false when the budget has no room for a new title, which always fits when no other one is
// queued. An upgrade always fits. The entry waits until start.
func (q *copyQueue) take(e *copyEntry, video string, others []string, disk *tempdisk.Disk) (bool, error) {
	q.mu.Lock()
	var used uint64
	for _, other := range q.entries {
		if other.Upgrade == nil {
			used += other.Bytes
		}
	}
	if e.Upgrade == nil && used > 0 && used+e.Bytes > q.budget {
		q.mu.Unlock()
		return false, nil
	}
	// The folder is the entry's own: a kill before the finish leaves an entry behind, and the API
	// then hands the same job out again.
	err := os.MkdirAll(q.dir, constants.JobDirPerm)
	if err == nil {
		e.dir, err = os.MkdirTemp(q.dir, e.JobID+"-")
	}
	if err != nil {
		q.mu.Unlock()
		return false, err
	}
	e.release = disk.Hold(e.dir, e.Bytes)
	e.show(copyWaiting, convert.CopyStats{})
	q.entries = append(q.entries, e)
	q.mu.Unlock()

	err = os.Rename(video, e.videoPath())
	for _, path := range others {
		if err == nil {
			err = os.Rename(path, filepath.Join(e.dir, filepath.Base(path)))
		}
	}
	if err == nil {
		err = e.save()
	}
	if err != nil {
		q.remove(e)
		return false, err
	}
	return true, nil
}

// start lets the runner work on e.
func (q *copyQueue) start(e *copyEntry) {
	q.mu.Lock()
	defer q.mu.Unlock()
	e.ready = true
	q.signal()
}

// remove drops e and deletes its files.
func (q *copyQueue) remove(e *copyEntry) {
	q.deleteFolder(e.dir)
	e.release()
	q.mu.Lock()
	defer q.mu.Unlock()
	q.entries = slices.DeleteFunc(q.entries, func(other *copyEntry) bool { return other == e })
	q.signal()
}

func (q *copyQueue) deleteFolder(dir string) {
	if err := os.RemoveAll(dir); err != nil {
		q.log.Warn("could not delete a copy queue folder", "dir", dir, "err", err)
	}
}

// moveBack puts e behind every other entry until the next restart.
func (q *copyQueue) moveBack(e *copyEntry) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.putLast(e)
}

// putLast is moveBack for callers that hold mu.
func (q *copyQueue) putLast(e *copyEntry) {
	e.show(copyWaiting, convert.CopyStats{})
	q.entries = append(slices.DeleteFunc(q.entries, func(other *copyEntry) bool { return other == e }), e)
}

// next waits for a ready entry, an upgrade or a new title, and returns the first, or nil once ctx
// ends.
func (q *copyQueue) next(ctx context.Context, upgrade bool) *copyEntry {
	var found *copyEntry
	q.waitUntil(ctx, func() bool {
		i := slices.IndexFunc(q.entries, func(e *copyEntry) bool { return e.ready && (e.Upgrade != nil) == upgrade })
		if i >= 0 {
			found = q.entries[i]
		}
		return i >= 0
	})
	return found
}

// waitUntil returns once ok, called with mu held, is true, or with the cause once ctx ends.
func (q *copyQueue) waitUntil(ctx context.Context, ok func() bool) error {
	for ctx.Err() == nil {
		q.mu.Lock()
		done, changed := ok(), q.changed
		q.mu.Unlock()
		if done {
			return nil
		}
		select {
		case <-changed:
		case <-ctx.Done():
		}
	}
	return context.Cause(ctx)
}

// busy reports whether any title has copies to make or add, or an open job that waits for its copies.
func (q *copyQueue) busy() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return slices.ContainsFunc(q.entries, func(e *copyEntry) bool { return e.ready || e.lease != nil })
}

// setState records what e does now, outside an encode.
func (q *copyQueue) setState(e *copyEntry, s copyState) {
	q.mu.Lock()
	defer q.mu.Unlock()
	e.show(s, convert.CopyStats{})
	q.signal()
}

// rest records whether the new titles' runner waits before another try, which lets upgrades go on.
func (q *copyQueue) rest(on bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.resting = on
	q.signal()
}
