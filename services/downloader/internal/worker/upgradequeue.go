package worker

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// upgradeJob is the saved part of an upgrade or re-download in the copy queue: what its job needs to
// finish once its copies are made.
type upgradeJob struct {
	// Location and AudioLanguage are the task's the files were made from. The API may hand the job
	// out again with others, and the files are no use then. Location is a DownloadLocation message.
	Location      []byte
	AudioLanguage string
	// Finish is the FinishDownloadJobRequest message without its lease, object IDs and copies.
	Finish []byte
	// Audio names each audio track's files in the entry's folder, in Finish's order.
	Audio []queuedAudio
	// Subtitles are attached after the finish. Their paths are names in the entry's folder.
	Subtitles []convert.Subtitle
	// Skipped are the planned copies that will not come.
	Skipped []queuedSkip
}

type queuedAudio struct {
	File string
	// Fallback is empty for a track without one.
	Fallback string
}

type queuedSkip struct {
	Kind   cinemav1.CopyKind
	Reason cinemav1.CopySkipReason
	Error  string
}

// upgradeState is the unsaved part of a queued upgrade. All but hold are guarded by the queue's mu.
type upgradeState struct {
	// hold is locked by whoever runs the open job, one lease at a time.
	hold *sync.Mutex
	// made is closed once the copies are encoded or given up. The runner leaves the entry alone then.
	made chan struct{}
	// lease is the open job's, nil while the API has the job.
	lease *lease
	// copied tells a lease how far the copies are, nil before their encode starts.
	copied func(l *lease)
	// stopTurn stops the runner's work on the entry, nil when it is not working on it.
	stopTurn context.CancelFunc
	// expiry drops the files when the API never hands the job out again, nil while it is open.
	expiry *time.Timer
}

func newUpgradeState() upgradeState {
	return upgradeState{hold: &sync.Mutex{}, made: make(chan struct{})}
}

// skip gives up copies, for reason.
func (e *copyEntry) skip(copies []queuedCopy, reason cinemav1.CopySkipReason, why string, log *slog.Logger) {
	for _, c := range copies {
		log.Warn("copy skipped", "kind", c.Kind.String(), "reason", reason.String(), "err", why)
		e.Upgrade.Skipped = append(e.Upgrade.Skipped, queuedSkip{Kind: c.Kind, Reason: reason, Error: why})
	}
	e.dropCopies(copies)
}

// skipUnmade gives up every copy not made yet, for reason.
func (e *copyEntry) skipUnmade(reason cinemav1.CopySkipReason, why string, log *slog.Logger) {
	for !e.encoded() {
		e.skip(e.nextRun(), reason, why, log)
	}
}

// loadUpgrade readies an upgrade an earlier run left. Its copies go on being made while the API has
// its job, unless they are what keeps killing the downloader.
func (e *copyEntry) loadUpgrade(log *slog.Logger) {
	e.upgradeState = newUpgradeState()
	if !e.encoded() && e.Runs >= constants.CopyMaxLostRuns {
		// No space is the reason that lets the backfill try them again.
		e.skipUnmade(cinemav1.CopySkipReason_COPY_SKIP_REASON_NO_SPACE, "the downloader was killed too often while making the copies", log)
		if err := e.save(); err != nil {
			log.Warn("could not save a queued title", "err", err)
		}
	}
	if e.encoded() {
		e.ready = false
		close(e.made)
	}
}

// madeFrom reports whether e's files are what task asks for.
func (e *copyEntry) madeFrom(task *cinemav1.DownloadTask) bool {
	var from cinemav1.DownloadLocation
	return proto.Unmarshal(e.Upgrade.Location, &from) == nil && proto.Equal(&from, task.GetLocation()) &&
		e.Upgrade.AudioLanguage == task.GetAudioLanguage()
}

// upgrade returns the queued upgrade of a job, or nil.
func (q *copyQueue) upgrade(jobID string) *copyEntry {
	q.mu.Lock()
	defer q.mu.Unlock()
	i := slices.IndexFunc(q.entries, func(e *copyEntry) bool { return e.Upgrade != nil && e.JobID == jobID })
	if i < 0 {
		return nil
	}
	return q.entries[i]
}

// open makes l the lease e's job runs under and returns false when e is no longer queued. Callers
// hold e.hold.
func (q *copyQueue) open(e *copyEntry, l *lease) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !slices.Contains(q.entries, e) {
		return false
	}
	if e.expiry != nil {
		e.expiry.Stop()
		e.expiry = nil
	}
	e.lease = l
	e.showStep()
	if e.copied != nil {
		e.copied(l)
	}
	if err := os.Remove(e.path(constants.CopyParkedName)); err != nil && !os.IsNotExist(err) {
		q.log.Warn("could not note that an upgrade is open again", "job", e.JobID, "err", err)
	}
	return true
}

// park keeps e's files, whose job went back to the API, until the API hands it out again or wait has
// passed, counting the time before a restart. Callers hold e.hold, or know that nobody else has e yet.
func (q *copyQueue) park(e *copyEntry, wait time.Duration) {
	marker := e.path(constants.CopyParkedName)
	if info, err := os.Stat(marker); err == nil {
		wait -= time.Since(info.ModTime())
	} else if err := os.WriteFile(marker, nil, constants.CopyFilePerm); err != nil {
		q.log.Warn("could not note when an upgrade went back to the API", "job", e.JobID, "err", err)
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	e.lease = nil
	if e.state == copySaving {
		e.state = copyWaiting
	}
	e.expiry = time.AfterFunc(wait, func() {
		e.hold.Lock()
		defer e.hold.Unlock()
		q.mu.Lock()
		open := e.lease != nil
		q.mu.Unlock()
		if !open {
			q.log.Warn("dropping an upgrade's files, the API did not hand its job out again", "job", e.JobID, "file", e.Name)
			q.drop(e)
		}
	})
}

// drop stops any work on the upgrade e and deletes its files. Callers hold e.hold.
func (q *copyQueue) drop(e *copyEntry) {
	q.mu.Lock()
	if e.expiry != nil {
		e.expiry.Stop()
	}
	q.mu.Unlock()
	q.giveUp(e)
	q.remove(e)
}

// giveUp ends the encode of e's copies and returns once the runner has let go of e.
func (q *copyQueue) giveUp(e *copyEntry) {
	q.mu.Lock()
	switch {
	case !e.ready:
	case e.stopTurn != nil:
		e.stopTurn()
	default:
		e.ready = false
		close(e.made)
	}
	q.mu.Unlock()
	<-e.made
}

// startTurn returns the context for the runner's work on the upgrade e, which giveUp ends, or nil
// when e was given up already.
func (q *copyQueue) startTurn(ctx context.Context, e *copyEntry) context.Context {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !e.ready {
		return nil
	}
	turn, stop := context.WithCancel(ctx)
	e.stopTurn = stop
	return turn
}

// endTurn ends the runner's work on e. Its copies are over when done is set or giveUp stopped the
// turn. Otherwise e waits behind every other entry for another turn.
func (q *copyQueue) endTurn(e *copyEntry, turn context.Context, done bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	over := done || turn.Err() != nil
	e.stopTurn()
	e.stopTurn = nil
	if over {
		e.ready = false
		e.show(copyWaiting, convert.CopyStats{})
		close(e.made)
		return
	}
	q.putLast(e)
}

// waitTurn holds an upgrade's next chunk back while a new title still wants its copies encoded. The
// slot alone would let the two take turns.
func (q *copyQueue) waitTurn(ctx context.Context, e *copyEntry) error {
	if e.Upgrade == nil {
		return nil
	}
	return q.waitUntil(ctx, func() bool {
		return q.resting || !slices.ContainsFunc(q.entries, func(other *copyEntry) bool {
			return other.Upgrade == nil && other.ready && other.state != copySaving
		})
	})
}

// progress records how far e's current run is, and whether it encodes now or waits for its turn. An
// upgrade's job reports it too, now or once that is open.
func (q *copyQueue) progress(e *copyEntry, state copyState, s convert.CopyStats) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if state == copyWaiting {
		// Nobody knows when a paused encode goes on, so it has no time left to show.
		s.Took = 0
	}
	e.show(state, s)
	q.signal()
	kinds := kindsOf(e.nextRun())
	e.copied = func(l *lease) { l.copied(kinds, s) }
	if e.lease != nil {
		e.copied(e.lease)
	}
}

// path is where e keeps the file of this name.
func (e *copyEntry) path(name string) string {
	return filepath.Join(e.dir, name)
}
