package relay

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// generator builds one HLS response body with ffmpeg. found is false when the named part does
// not exist.
type generator func(ctx context.Context) (data []byte, found bool, err error)

// slots returns the channel that caps ffmpeg work for player requests, sized on first use.
func (r *Relay) slots() chan struct{} {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ffmpegSlots == nil {
		n := r.FFmpegLimit
		if n <= 0 {
			n = constants.RelayFFmpegLimit
		}
		r.ffmpegSlots = make(chan struct{}, n)
	}
	return r.ffmpegSlots
}

// acquireSlot waits for a free ffmpeg slot until the wait runs out or the player hangs up.
// It returns the release func, or nil when no slot came free.
func (r *Relay) acquireSlot(ctx context.Context) func() {
	slots := r.slots()
	wait := r.SlotWait
	if wait <= 0 {
		wait = constants.RelaySlotWait
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case slots <- struct{}{}:
		return func() { <-slots }
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return nil
	}
}

// serveGenerated runs gen and sends its bytes inside one ffmpeg slot. The slot is held until
// the bytes are written, so slow players cannot pile up segments in memory either.
func (r *Relay) serveGenerated(w http.ResponseWriter, req *http.Request, contentType string, gen generator) {
	release := r.acquireSlot(req.Context())
	if release == nil {
		w.Header().Set("Retry-After", strconv.Itoa(int(constants.RelayBusyRetryAfter.Seconds())))
		http.Error(w, http.StatusText(http.StatusServiceUnavailable), http.StatusServiceUnavailable)
		return
	}
	defer release()
	data, found, err := gen(req.Context())
	if !found {
		http.NotFound(w, req)
		return
	}
	if err != nil {
		http.Error(w, http.StatusText(http.StatusBadGateway), http.StatusBadGateway)
		return
	}
	writeMedia(w, req, contentType, data)
}

// writeMedia sends a cacheable HLS part. A write deadline frees the connection, and the slot
// held around it, when the player stops reading.
func writeMedia(w http.ResponseWriter, req *http.Request, contentType string, data []byte) {
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	if req.Method == http.MethodHead {
		return
	}
	rc := http.NewResponseController(w)
	// The server sets no write timeout, so the deadline would otherwise outlive this response
	// and cut a later stream on the same keep-alive connection.
	if rc.SetWriteDeadline(time.Now().Add(constants.RelayWriteTimeout)) == nil {
		defer rc.SetWriteDeadline(time.Time{})
	}
	_, _ = w.Write(data)
	_ = rc.Flush()
}
