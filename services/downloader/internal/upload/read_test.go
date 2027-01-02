package upload

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

func TestReadTellsALostObjectFromAServiceThatIsDown(t *testing.T) {
	const body = "stored bytes"
	answer := func(status int, text string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) { http.Error(w, text, status) }
	}
	for _, tt := range []struct {
		name string
		get  http.HandlerFunc
		// unreadable is set when the object itself is the problem, and ok when the read works.
		unreadable, ok bool
	}{
		{name: "whole", ok: true, get: func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) }},
		{name: "a later chunk is lost", unreadable: true, get: func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Length", "100")
			_, _ = w.Write([]byte(body))
		}},
		{name: "the first chunk is lost", unreadable: true, get: answer(http.StatusInternalServerError, "chunk missing")},
		{name: "gone", unreadable: true, get: answer(http.StatusNotFound, "object not found")},
		{name: "the ticket is refused", get: answer(http.StatusUnauthorized, "ticket expired")},
		{name: "restarting", get: answer(http.StatusServiceUnavailable, "restarting")},
		{name: "sends nothing", get: func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "100")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v1/stream/obj-1" || r.Header.Get(constants.AuthorizationHeader) != "Bearer read-ticket" {
					t.Errorf("asked for %s with %q", r.URL.Path, r.Header.Get(constants.AuthorizationHeader))
				}
				if r.Method == http.MethodHead {
					w.Header().Set("Content-Length", "100")
					return
				}
				tt.get(w, r)
			}))
			defer srv.Close()
			u := New(nil, srv.Client(), srv.URL)
			u.readStall = 100 * time.Millisecond
			path := filepath.Join(t.TempDir(), "track.mp4")
			var reserved uint64
			err := u.Read(context.Background(), "obj-1", "read-ticket", path, func(_ context.Context, bytes uint64) error {
				reserved = bytes
				return nil
			})
			if (err == nil) != tt.ok || errors.Is(err, ErrUnreadable) != tt.unreadable {
				t.Errorf("read = %v, want ok %t and unreadable %t", err, tt.ok, tt.unreadable)
			}
			if reserved != 100 {
				t.Errorf("reserved %d bytes, want the object's 100", reserved)
			}
			if got, _ := os.ReadFile(path); tt.ok && string(got) != body {
				t.Errorf("wrote %q, want %q", got, body)
			}
		})
	}
}

func TestReadWaitsForRoomFirst(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodHead {
			t.Error("asked for the object before there was room for it")
		}
	}))
	defer srv.Close()
	full := errors.New("no room")
	err := New(nil, srv.Client(), srv.URL).Read(context.Background(), "obj-1", "t", filepath.Join(t.TempDir(), "track.mp4"),
		func(context.Context, uint64) error { return full })
	if !errors.Is(err, full) {
		t.Errorf("read = %v, want %v", err, full)
	}
}

func TestReadGivesUpOnAGatewayThatNeverAnswers(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
	defer srv.Close()
	u := New(nil, srv.Client(), srv.URL)
	u.readStall = 50 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := u.Read(ctx, "obj-1", "t", filepath.Join(t.TempDir(), "track.mp4"), func(context.Context, uint64) error { return nil })
	if err == nil || errors.Is(err, ErrUnreadable) || ctx.Err() != nil {
		t.Errorf("read = %v, want a stall that is not the object's fault", err)
	}
}
