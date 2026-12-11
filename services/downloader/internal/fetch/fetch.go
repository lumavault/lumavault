// Package fetch gets a job's source file into its temp folder, from an HTTPS link or a torrent.
package fetch

import (
	"context"
	"errors"
	"fmt"
	"io"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
)

// Reporter receives what a fetch learns as it runs.
type Reporter interface {
	// Progress receives bytes fetched so far and the total, which is 0 when unknown.
	Progress(downloaded, total uint64)
	// FileChosen receives a torrent's file list and the file the fetch takes, once its metadata
	// arrives. The candidate index is left for the caller to fill in.
	FileChosen(choice *cinemav1.TorrentFileChoice)
	// Swarm receives a reader for a torrent's swarm as the job sees it, once the torrent is
	// added. HTTPS fetches never call it. The reader is safe to call from any goroutine.
	Swarm(read func() *cinemav1.TorrentSwarm)
}

// Space reserves temp disk for a source before it is written, waiting while the disk is full.
type Space interface {
	Reserve(ctx context.Context, sourceBytes uint64) error
	// DetachSource keeps the source's share held past the attempt, until release is called.
	DetachSource() (release func())
}

// Fetcher downloads a task's candidate into dir and returns the path of the source file. It
// reserves space for the source before writing, and must stop promptly when ctx is cancelled.
type Fetcher interface {
	Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space Space, report Reporter) (string, error)
}

// ErrNotImplemented fails candidates of a kind the downloader cannot fetch yet.
var ErrNotImplemented = errors.New("fetching this kind of candidate is not implemented yet")

// Unsupported fails every candidate with ErrNotImplemented.
type Unsupported struct{}

// Fetch always fails with ErrNotImplemented.
func (Unsupported) Fetch(context.Context, *cinemav1.DownloadTask, string, Space, Reporter) (string, error) {
	return "", ErrNotImplemented
}

// ByLocation sends each candidate to the fetcher for its kind of link.
type ByLocation struct {
	HTTPS   Fetcher
	Torrent Fetcher
}

// Fetch picks a fetcher from the task's location.
func (b ByLocation) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space Space, report Reporter) (string, error) {
	loc := task.GetLocation()
	switch {
	case loc.GetHttpsUrl() != "":
		return b.HTTPS.Fetch(ctx, task, dir, space, report)
	case loc.GetTorrent() != nil:
		return b.Torrent.Fetch(ctx, task, dir, space, report)
	default:
		return "", fmt.Errorf("candidate has no link")
	}
}

// progressWriter reports each write, stops the copy once ctx is cancelled, and refuses bytes
// past the size that was reserved.
type progressWriter struct {
	ctx     context.Context
	w       io.Writer
	done    uint64
	total   uint64
	report  Reporter
	onWrite func()
}

// errTooManyBytes marks a source that sent more than it said it would.
var errTooManyBytes = errors.New("source sent more bytes than its reported size")

func (p *progressWriter) Write(b []byte) (int, error) {
	if err := p.ctx.Err(); err != nil {
		return 0, context.Cause(p.ctx)
	}
	if p.done+uint64(len(b)) > p.total {
		return 0, errTooManyBytes
	}
	n, err := p.w.Write(b)
	p.done += uint64(n)
	p.report.Progress(p.done, p.total)
	if p.onWrite != nil {
		p.onWrite()
	}
	return n, err
}
