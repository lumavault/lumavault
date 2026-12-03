package worker

import (
	"sync"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
)

// lease is a running job's lease token, expiry, and progress, shared by the job and the
// goroutine that renews its lease.
type lease struct {
	mu         sync.Mutex
	tok        string
	expires    time.Time
	downloaded uint64
	total      uint64
}

func newLease(task *cinemav1.DownloadTask) *lease {
	l := &lease{}
	l.reset(task)
	return l
}

// reset moves to a new candidate, which carries its own lease and starts from zero.
func (l *lease) reset(task *cinemav1.DownloadTask) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.tok = task.GetLeaseToken()
	l.expires = task.GetLeaseExpiresAt().AsTime()
	l.downloaded = 0
	l.total = task.GetSizeBytes()
}

func (l *lease) token() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.tok
}

func (l *lease) expiresAt() time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.expires
}

func (l *lease) renewed(expires time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.expires = expires
}

// setProgress matches fetch.Progress. A total of 0 keeps the size the source reported.
func (l *lease) setProgress(downloaded, total uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.downloaded = downloaded
	if total > 0 {
		l.total = total
	}
}

func (l *lease) progress() (downloaded, total uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.downloaded, l.total
}
