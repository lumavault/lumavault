package upload

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrUnreadable marks a stored object that the Gateway, which did answer, could not hand over whole:
// it is gone, or a chunk of it is lost or damaged.
var ErrUnreadable = errors.New("stored object cannot be read")

// Read writes a stored object to path with a ticket that reads it. It calls reserve with the
// object's size first, and sends nothing while reserve waits for room.
func (u *Uploader) Read(ctx context.Context, objectID, ticket, path string, reserve func(ctx context.Context, bytes uint64) error) error {
	stalled := fmt.Errorf("read object %s: nothing received for %s", objectID, u.readStall)
	headCtx, stop := context.WithTimeoutCause(ctx, u.readStall, stalled)
	defer stop()
	head, err := u.openObject(headCtx, http.MethodHead, objectID, ticket)
	if err != nil {
		return err
	}
	head.Body.Close()
	if err := reserve(ctx, uint64(max(0, head.ContentLength))); err != nil {
		return err
	}

	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	watchdog := time.AfterFunc(u.readStall, func() { cancel(stalled) })
	defer watchdog.Stop()
	res, err := u.openObject(ctx, http.MethodGet, objectID, ticket)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	_, err = io.Copy(f, &resetOnRead{r: res.Body, timer: watchdog, d: u.readStall})
	err = errors.Join(err, f.Close())
	switch {
	case err == nil:
		return nil
	case ctx.Err() != nil:
		return context.Cause(ctx)
	case errors.Is(err, io.ErrUnexpectedEOF):
		// The Gateway cuts an answer short when it meets a chunk it cannot read.
		return fmt.Errorf("%w: %s ended early: %w", ErrUnreadable, objectID, err)
	}
	return fmt.Errorf("read object %s: %w", objectID, err)
}

// openObject asks for a stored object and returns the answer, whose body the caller closes, once it
// is known to be a good one.
func (u *Uploader) openObject(ctx context.Context, method, objectID, ticket string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, u.baseURL+"/"+constants.StreamPath+objectID, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set(constants.AuthorizationHeader, constants.BearerPrefix+ticket)
	res, err := u.httpClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, context.Cause(ctx)
		}
		return nil, fmt.Errorf("read object %s: %w", objectID, err)
	}
	if res.StatusCode == http.StatusOK {
		return res, nil
	}
	defer res.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(res.Body, constants.MaxErrorBodyBytes))
	err = fmt.Errorf("read object %s: gateway returned %s: %s", objectID, res.Status, strings.TrimSpace(string(msg)))
	// 500 is what the Gateway answers when the object's first chunk is lost.
	if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusInternalServerError {
		err = fmt.Errorf("%w: %w", ErrUnreadable, err)
	}
	return nil, err
}
