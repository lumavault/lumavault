package main

import (
	"crypto/rand"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"time"
)

// logLevelFromEnv reads the log level, so the downloader and the services it calls are tuned the
// same way. Unset means info.
func logLevelFromEnv() (slog.Level, error) {
	var level slog.Level
	v := os.Getenv(envLogLevel)
	if v == "" {
		return slog.LevelInfo, nil
	}
	if err := level.UnmarshalText([]byte(v)); err != nil {
		return level, fmt.Errorf("%s: %w", envLogLevel, err)
	}
	return level, nil
}

// requestIDTransport gives every call to the API and Gateway its own request id, which both log,
// and writes a debug line per call carrying the same id.
type requestIDTransport struct {
	base http.RoundTripper
	log  *slog.Logger
}

func (t requestIDTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	id := newRequestID()
	// A RoundTripper must not change the caller's request, so the header goes on a copy.
	r = r.Clone(r.Context())
	r.Header.Set(headerRequestID, id)
	start := time.Now()
	res, err := t.base.RoundTrip(r)
	attrs := []any{"request_id", id, "method", r.Method, "host", r.URL.Host, "path", r.URL.Path, "duration_ms", time.Since(start).Milliseconds()}
	if err != nil {
		t.log.DebugContext(r.Context(), "call failed", append(attrs, "err", err)...)
		return nil, err
	}
	t.log.DebugContext(r.Context(), "call", append(attrs, "status", res.StatusCode)...)
	return res, nil
}

// newRequestID returns a random version 4 UUID.
func newRequestID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}
