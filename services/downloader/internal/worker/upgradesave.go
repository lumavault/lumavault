package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"connectrpc.com/connect/v2"
	"google.golang.org/protobuf/proto"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// upgradeFile is one file an upgrade stores before it finishes.
type upgradeFile struct {
	path string
	// copyKind is set for a quality copy.
	copyKind cinemav1.CopyKind
	// save is the progress the file counts toward. The video and audio files share one.
	save *fileSave
	// use puts the stored object into the finish.
	use func(finish *cinemav1.FinishDownloadJobRequest, objectID string)

	objectID string
	storedAt time.Time
}

func (f *upgradeFile) stale() bool {
	return f.objectID == "" || time.Since(f.storedAt) > constants.UpgradeUploadMaxAge
}

// upgradeSave is an upgrade's files on their way to the Gateway. It remembers what is stored, so
// another try does not store it twice.
type upgradeSave struct {
	entry *copyEntry
	plans plannedFiles
	files []*upgradeFile
}

func (w *Worker) newUpgradeSave(e *copyEntry, l *lease) (*upgradeSave, error) {
	// Copies go last, so on a tight disk they are what does not fit. A refused video ends the job.
	files := []*upgradeFile{{path: e.videoPath(), use: func(r *cinemav1.FinishDownloadJobRequest, id string) { r.HlsVideoObjectId = id }}}
	for i, a := range e.Upgrade.Audio {
		files = append(files, &upgradeFile{path: e.path(a.File), use: func(r *cinemav1.FinishDownloadJobRequest, id string) { r.AudioTracks[i].ObjectId = id }})
		if a.Fallback != "" {
			files = append(files, &upgradeFile{path: e.path(a.Fallback), use: func(r *cinemav1.FinishDownloadJobRequest, id string) { r.AudioTracks[i].AacFallbackObjectId = id }})
		}
	}
	var original []string
	for _, f := range files {
		original = append(original, f.path)
	}
	w.copies.startSaving(e, original)
	for _, c := range e.Copies {
		files = append(files, &upgradeFile{path: e.path(c.File), copyKind: c.Kind, use: func(r *cinemav1.FinishDownloadJobRequest, id string) {
			r.Copies = append(r.Copies, &cinemav1.FinishedCopy{Kind: c.Kind, ObjectId: id})
		}})
	}
	paths := make([]string, len(files))
	saves := make(map[string]*fileSave, len(files))
	for i, f := range files {
		f.save = e.file(f.copyKind)
		paths[i], saves[f.path] = f.path, f.save
	}
	plans, err := planFiles(paths, saves, l)
	return &upgradeSave{entry: e, plans: plans, files: files}, err
}

// stored reports whether every file that counts toward save is stored.
func (s *upgradeSave) stored(save *fileSave) bool {
	return !slices.ContainsFunc(s.files, func(f *upgradeFile) bool { return f.save == save && f.stale() })
}

// saveUpgrade stores the files not stored lately, then finishes the job with all of them. A file or
// copy that does not fit waits for room as the API says, and a copy it gives up on is skipped.
func (w *Worker) saveUpgrade(ctx context.Context, s *upgradeSave, l *lease, log *slog.Logger) (*cinemav1.FinishDownloadJobResponse, error) {
	e := s.entry
	// Waiting for room can take so long that the first files must be stored again.
	for slices.ContainsFunc(s.files, (*upgradeFile).stale) {
		l.savingPhase(cinemav1.SavingPhase_SAVING_PHASE_UPLOADING, s.plans.total)
		for _, f := range s.files {
			if f.stale() {
				f.save.wait()
			}
		}
		for _, f := range slices.Clone(s.files) {
			plan := s.plans.byPath[f.path]
			if !s.stored(f.save) {
				l.savingFile(f.save)
			}
			if !f.stale() {
				l.saved(plan.SizeBytes)
				continue
			}
			id, err := w.upload(ctx, e.JobID, f.path, f.copyKind, plan, l, log)
			if reason, skip := copyRefusal(f, err); skip {
				// Out of Copies before it is saved, so a restart does not try it again.
				i := slices.IndexFunc(e.Copies, func(c queuedCopy) bool { return c.Kind == f.copyKind })
				e.Copies = slices.Delete(e.Copies, i, i+1)
				e.Upgrade.Skipped = append(e.Upgrade.Skipped, queuedSkip{Kind: f.copyKind, Reason: reason, Error: err.Error()})
				w.saveEntry(e, log)
				w.copies.dropFile(e, f.copyKind)
				log.Warn("copy skipped", "kind", f.copyKind.String(), "reason", reason.String(), "err", err)
				s.files = slices.DeleteFunc(s.files, func(other *upgradeFile) bool { return other == f })
				continue
			}
			if err != nil {
				// The next try may come much later.
				l.savingFile(nil)
				return nil, err
			}
			f.objectID, f.storedAt = id, time.Now()
			if s.stored(f.save) {
				l.fileStored()
			}
		}
	}

	finish := &cinemav1.FinishDownloadJobRequest{}
	if err := proto.Unmarshal(e.Upgrade.Finish, finish); err != nil {
		return nil, err
	}
	finish.LeaseToken = l.token()
	for _, f := range s.files {
		f.use(finish, f.objectID)
	}
	for _, k := range e.Upgrade.Skipped {
		finish.SkippedCopies = append(finish.SkippedCopies, &cinemav1.SkippedCopy{Kind: k.Kind, Reason: k.Reason, Error: k.Error})
	}
	res, err := finishWithRetry(ctx, w.api, finish, w.cfg.FinishRetryDelays, constants.FinishShutdownBudget, log)
	if err == nil {
		return res, nil
	}
	if code := connect.CodeOf(err); !finishRetryCodes[code] {
		// The API deleted the uploads with its refusal.
		for _, f := range s.files {
			f.objectID = ""
		}
		if code == connect.CodeInvalidArgument {
			return nil, fmt.Errorf("%w: %w", errUpgradeRefused, err)
		}
	}
	return nil, err
}

// copyRefusal reports whether err ends one quality copy rather than the save, and why.
func copyRefusal(f *upgradeFile, err error) (cinemav1.CopySkipReason, bool) {
	switch {
	case err == nil || f.copyKind == cinemav1.CopyKind_COPY_KIND_UNSPECIFIED:
		return 0, false
	case errors.Is(err, errStorageWaitOver):
		return cinemav1.CopySkipReason_COPY_SKIP_REASON_NO_SPACE, true
	case connect.CodeOf(err) == connect.CodeInvalidArgument:
		return cinemav1.CopySkipReason_COPY_SKIP_REASON_FAILED, true
	}
	return 0, false
}
