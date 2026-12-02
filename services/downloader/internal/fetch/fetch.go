// Package fetch gets a job's file into its temp folder. Real HTTPS and BitTorrent fetching
// come later. For now a configured local file stands in for every candidate, so the job loop
// can run end to end.
package fetch

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
)

// Progress receives bytes fetched so far and the total, which is 0 when unknown.
type Progress func(downloaded, total uint64)

// Fetcher downloads a task's candidate into dir and returns the path of the file to store.
// It must stop promptly when ctx is cancelled.
type Fetcher interface {
	Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, progress Progress) (string, error)
}

// ErrNotImplemented fails every candidate until real fetching exists.
var ErrNotImplemented = errors.New("fetching candidates is not implemented yet")

// Unsupported is the fetcher used when no local file is configured.
type Unsupported struct{}

// Fetch always fails with ErrNotImplemented.
func (Unsupported) Fetch(context.Context, *cinemav1.DownloadTask, string, Progress) (string, error) {
	return "", ErrNotImplemented
}

// LocalFile copies one local file into the job's folder for every candidate.
type LocalFile struct {
	Path string
}

// Fetch copies the file into dir, reporting progress as it goes.
func (l LocalFile) Fetch(ctx context.Context, _ *cinemav1.DownloadTask, dir string, progress Progress) (string, error) {
	src, err := os.Open(l.Path)
	if err != nil {
		return "", err
	}
	defer src.Close()
	info, err := src.Stat()
	if err != nil {
		return "", err
	}
	dstPath := filepath.Join(dir, filepath.Base(l.Path))
	dst, err := os.Create(dstPath)
	if err != nil {
		return "", err
	}
	defer dst.Close()

	total := uint64(info.Size())
	w := &progressWriter{ctx: ctx, w: dst, total: total, progress: progress}
	if _, err := io.Copy(w, src); err != nil {
		return "", err
	}
	return dstPath, dst.Close()
}

// progressWriter reports each write and stops the copy once ctx is cancelled.
type progressWriter struct {
	ctx      context.Context
	w        io.Writer
	done     uint64
	total    uint64
	progress Progress
}

func (p *progressWriter) Write(b []byte) (int, error) {
	if err := p.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := p.w.Write(b)
	p.done += uint64(n)
	p.progress(p.done, p.total)
	return n, err
}
