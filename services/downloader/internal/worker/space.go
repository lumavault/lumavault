package worker

import (
	"context"

	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/tempdisk"
)

// waitSpace tells onWait when a fetch starts and stops waiting for temp disk space, so time
// spent waiting for room on the scratch disk is not mistaken for a slow or stuck source.
type waitSpace struct {
	fetch.Space
	onWait func(waiting bool)
}

func (s waitSpace) Reserve(ctx context.Context, sourceBytes uint64) error {
	s.onWait(true)
	defer s.onWait(false)
	return s.Space.Reserve(ctx, sourceBytes)
}

// countWritten passes reports on and tells the space how much of the source is on disk. A
// torrent writes outside the job's folder until it ends, so the fetch's count is the only
// measure of it.
type countWritten struct {
	fetch.Reporter
	space *tempdisk.Space
}

func (c countWritten) Progress(downloaded, total uint64) {
	c.space.Wrote(downloaded)
	c.Reporter.Progress(downloaded, total)
}
