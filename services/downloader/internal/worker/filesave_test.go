package worker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"google.golang.org/protobuf/proto"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
)

const (
	hashing   = cinemav1.SavingPhase_SAVING_PHASE_HASHING
	uploading = cinemav1.SavingPhase_SAVING_PHASE_UPLOADING
)

// describeFiles lists each file as its name and what it does, such as "720P uploading 0/17".
func describeFiles(files []*cinemav1.CopyQueueFile) string {
	var out []string
	for _, f := range files {
		state := "waiting"
		switch s := f.GetState().(type) {
		case *cinemav1.CopyQueueFile_Encoding:
			state = fmt.Sprintf("making %d%%", s.Encoding.GetPercent())
			if s.Encoding.SecondsLeft != nil {
				state += fmt.Sprintf(" %ds", s.Encoding.GetSecondsLeft())
			}
		case *cinemav1.CopyQueueFile_Made:
			state = "made"
		case *cinemav1.CopyQueueFile_Saving:
			phase := strings.ToLower(strings.TrimPrefix(s.Saving.GetPhase().String(), "SAVING_PHASE_"))
			state = fmt.Sprintf("%s %d/%d", phase, s.Saving.GetDoneBytes(), s.Saving.GetTotalBytes())
		case *cinemav1.CopyQueueFile_StoredInMs:
			state = "stored"
		}
		name := strings.TrimPrefix(strings.TrimPrefix(f.GetKind().String(), "COPY_KIND_"), "H264_")
		if f.GetKind() == cinemav1.CopyKind_COPY_KIND_UNSPECIFIED {
			name = "original"
		}
		out = append(out, name+" "+state)
	}
	return strings.Join(out, ", ")
}

// watchingUploader notes what the copy queue's status says of its first title's files before every
// upload, and after the first one, which it then fails with err when that is set.
type watchingUploader struct {
	Uploader
	files func() string
	err   error

	mu   sync.Mutex
	seen []string
}

func (u *watchingUploader) note() {
	u.mu.Lock()
	defer u.mu.Unlock()
	if s := u.files(); s != "" {
		u.seen = append(u.seen, s)
	}
}

func (u *watchingUploader) Upload(ctx context.Context, path string, plan upload.Plan, ticket string) (string, error) {
	u.note()
	id, err := u.Uploader.Upload(ctx, path, plan, ticket)
	if u.err != nil && err == nil && len(u.seen) > 0 {
		u.note()
		id, err, u.err = "", u.err, nil
	}
	return id, err
}

func TestEachFileOfASaveReportsItsProgress(t *testing.T) {
	// The fake copies hold their own file names: 17 and 16 bytes. The upgrade's original is a video of
	// 1000 bytes, two tracks of 8 and a fallback of 11.
	for _, tt := range []struct {
		name string
		task *cinemav1.DownloadTask
		err  error
		want []string
	}{
		{"new title", task("job-1", "link"), nil, []string{
			"720P uploading 0/17, 480P made",
			"720P stored, 480P uploading 0/16",
		}},
		{"new title whose first copy has no room", task("job-1", "link"), upload.ErrNoSpace, []string{
			"720P uploading 0/17, 480P made",
			"720P uploading 17/17, 480P made",
			// The first is skipped.
			"480P uploading 0/16",
		}},
		{"new title whose first upload fails", task("job-1", "link"), errors.New("gateway restarting"), []string{
			"720P uploading 0/17, 480P made",
			"720P uploading 17/17, 480P made",
			"720P uploading 0/17, 480P made",
			"720P stored, 480P uploading 0/16",
		}},
		{"upgrade", upgradeTask("job-1", "link"), nil, []string{
			"original uploading 0/1027, 720P made, 480P made",
			"original uploading 1000/1027, 720P made, 480P made",
			"original uploading 1008/1027, 720P made, 480P made",
			"original uploading 1016/1027, 720P made, 480P made",
			"original stored, 720P uploading 0/17, 480P made",
			"original stored, 720P stored, 480P uploading 0/16",
		}},
		{"upgrade whose first upload fails", upgradeTask("job-1", "link"), errors.New("gateway restarting"), []string{
			"original uploading 0/1027, 720P made, 480P made",
			"original uploading 1000/1027, 720P made, 480P made",
			// Before the next try.
			"original waiting, 720P made, 480P made",
			"original uploading 0/1027, 720P made, 480P made",
			"original uploading 1000/1027, 720P made, 480P made",
			"original uploading 1008/1027, 720P made, 480P made",
			"original uploading 1016/1027, 720P made, 480P made",
			"original stored, 720P uploading 0/17, 480P made",
			"original stored, 720P stored, 480P uploading 0/16",
		}},
		{"upgrade whose first upload has no room", upgradeTask("job-1", "link"), upload.ErrNoSpace, []string{
			"original uploading 0/1027, 720P made, 480P made",
			"original uploading 1000/1027, 720P made, 480P made",
			// While it waits for room.
			"original waiting, 720P made, 480P made",
			// The same bytes again, not on top of the first try's.
			"original uploading 0/1027, 720P made, 480P made",
			"original uploading 1000/1027, 720P made, 480P made",
			"original uploading 1008/1027, 720P made, 480P made",
			"original uploading 1016/1027, 720P made, 480P made",
			"original stored, 720P uploading 0/17, 480P made",
			"original stored, 720P stored, 480P uploading 0/16",
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var h *harness
			ready := make(chan struct{})
			uploads := &watchingUploader{err: tt.err}
			uploads.files = func() string {
				<-ready
				if q := h.worker.copies.status(); len(q) > 0 {
					return describeFiles(q[0].GetFiles())
				}
				return ""
			}
			// The log line comes right before the wait for the next try.
			log := slog.New(slog.NewTextHandler(io.Discard, &slog.HandlerOptions{ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
				if a.Value.String() == "could not finish the upgrade yet" {
					uploads.note()
				}
				return a
			}}))
			h = start(t, copyAPI(tt.task), countFetches(t), 1, options{log: log, retryBackoff: time.Millisecond, converter: shortSubtitles{}, startCopies: (&fakeEncoder{}).start,
				uploader: func(u Uploader) Uploader {
					uploads.Uploader = u
					return uploads
				}})
			h.api.onWait = func(string) { uploads.note() }
			close(ready)
			h.waitDone(t, 1)
			waitFor(t, "the queue to empty", h.queueEmpty)
			h.shutdown()
			if !slices.Equal(uploads.seen, tt.want) {
				t.Errorf("files were\n%s\nwant\n%s", strings.Join(uploads.seen, "\n"), strings.Join(tt.want, "\n"))
			}
		})
	}
}

func TestAFilesProgressHasItsOwnSpeedAndTime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		l := newLease(&cinemav1.DownloadTask{JobId: "job-1"})
		original := &fileSave{total: 4000}
		next := &fileSave{kind: kind720, total: 1000}

		l.savingPhase(hashing, 5000)
		l.savingFile(original)
		time.Sleep(10 * time.Second)
		l.saved(4000)
		l.savingFile(next)
		l.saved(1000)
		if got := describeFiles([]*cinemav1.CopyQueueFile{original.status(), next.status()}); got != "original waiting, 720P hashing 1000/1000" {
			t.Errorf("after the original was hashed: %s", got)
		}

		time.Sleep(time.Minute)
		l.savingPhase(uploading, 5000)
		l.savingFile(original)
		original.status()
		time.Sleep(4 * time.Second)
		l.saved(2000)
		p := original.status().GetSaving()
		if p.GetDoneBytes() != 2000 || p.GetBytesPerSecond() != 500 || p.GetSecondsLeft() != 4 {
			t.Errorf("progress = %v, want 2000 bytes at 500 a second with 4 seconds left", p)
		}
		l.rewindSaved(500)
		if p := original.status().GetSaving(); p.GetDoneBytes() != 500 {
			t.Errorf("%d bytes done after the upload started again from 500", p.GetDoneBytes())
		}

		l.pauseFile()
		if got := original.status(); !proto.Equal(got, &cinemav1.CopyQueueFile{}) {
			t.Errorf("file = %v while its upload waits for room, want nothing", got)
		}
		time.Sleep(time.Hour)
		l.rewindSaved(0)
		original.status()
		time.Sleep(400 * time.Millisecond)
		l.saved(400)
		if p := original.status().GetSaving(); p.GetDoneBytes() != 400 || p.GetBytesPerSecond() != 1000 {
			t.Errorf("progress = %v after the wait, want 400 bytes at 1000 a second", p)
		}

		// Only its own passes count, not the waits between them.
		l.fileStored()
		if got := original.status(); got.GetStoredInMs() != 14_400 {
			t.Errorf("stored file = %v, want 14.4 seconds", got)
		}
	})
}
