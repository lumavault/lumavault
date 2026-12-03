package fetch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// errStalled marks a download that received no bytes for the stall timeout.
var errStalled = errors.New("download stalled")

// HTTPS fetches stream links with one plain GET. Client must refuse private addresses, as
// netguard.Guard.Client does.
type HTTPS struct {
	Client *http.Client
	// StallTimeout overrides constants.StallTimeout when set, for tests.
	StallTimeout time.Duration
}

// Fetch learns the file's size, reserves space for it, then downloads it into dir.
func (h HTTPS) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space Space, progress Progress) (string, error) {
	link, err := url.Parse(task.GetLocation().GetHttpsUrl())
	if err != nil {
		return "", fmt.Errorf("invalid link: %w", err)
	}
	if link.Scheme != constants.HTTPSScheme || link.Host == "" {
		return "", fmt.Errorf("refused a %s link", link.Scheme)
	}

	// Ask for the size before reserving, so a GET never sits open while the job waits for space.
	size := h.headSize(ctx, link.String())
	if size == 0 {
		size = task.GetSizeBytes()
	}
	if size == 0 {
		return "", errors.New("source did not report its size")
	}
	if err := space.Reserve(ctx, size); err != nil {
		return "", err
	}
	return h.download(ctx, link, dir, size, progress)
}

// headSize returns the size a HEAD request reports, or 0 when it says nothing useful.
func (h HTTPS) headSize(ctx context.Context, link string) uint64 {
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, link, nil)
	if err != nil {
		return 0
	}
	res, err := h.Client.Do(req)
	if err != nil {
		return 0
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK || res.ContentLength <= 0 {
		return 0
	}
	return uint64(res.ContentLength)
}

func (h HTTPS) download(ctx context.Context, link *url.URL, dir string, size uint64, progress Progress) (string, error) {
	stall := h.StallTimeout
	if stall == 0 {
		stall = constants.StallTimeout
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	watchdog := time.AfterFunc(stall, func() { cancel(errStalled) })
	defer watchdog.Stop()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link.String(), nil)
	if err != nil {
		return "", err
	}
	res, err := h.Client.Do(req)
	if err != nil {
		if cause := context.Cause(ctx); errors.Is(cause, errStalled) {
			return "", cause
		}
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("source answered %s", res.Status)
	}
	if res.ContentLength > 0 && uint64(res.ContentLength) > size {
		return "", errTooManyBytes
	}

	dst := filepath.Join(dir, sourceName(res.Request.URL))
	f, err := os.Create(dst)
	if err != nil {
		return "", err
	}
	defer f.Close()
	w := &progressWriter{ctx: ctx, w: f, total: size, progress: progress, onWrite: func() { watchdog.Reset(stall) }}
	if _, err := io.Copy(w, res.Body); err != nil {
		if cause := context.Cause(ctx); cause != nil && !errors.Is(cause, context.Canceled) {
			return "", cause
		}
		return "", err
	}
	return dst, f.Close()
}

// sourceName picks a safe file name from a link's last path segment.
func sourceName(u *url.URL) string {
	name := path.Base(u.Path)
	if name == "" || name == "." || name == ".." || name == "/" {
		return constants.DefaultSourceName
	}
	return strings.Map(func(r rune) rune {
		if r == '/' || r == '\\' || r < ' ' {
			return '_'
		}
		return r
	}, name)
}
