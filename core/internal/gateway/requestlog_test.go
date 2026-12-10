package gateway

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"
)

var uuidV4 = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// captureDefaultLog points the default logger at a buffer for the test, at the given level.
func captureDefaultLog(t *testing.T, level slog.Level) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(NewLogHandler(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: level}))))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return &buf
}

func logLines(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var lines []map[string]any
	for _, raw := range bytes.Split(bytes.TrimSpace(buf.Bytes()), []byte("\n")) {
		if len(raw) == 0 {
			continue
		}
		var line map[string]any
		if err := json.Unmarshal(raw, &line); err != nil {
			t.Fatalf("log line %q is not JSON: %v", raw, err)
		}
		lines = append(lines, line)
	}
	return lines
}

func TestRequestLogKeepsWellFormedID(t *testing.T) {
	buf := captureDefaultLog(t, slog.LevelDebug)
	h := withRequestLog(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		slog.WarnContext(r.Context(), "inside")
		w.WriteHeader(http.StatusTeapot)
	}))
	req := httptest.NewRequest(http.MethodGet, "/v1/chunks/abc?ticket=secret", nil)
	req.Header.Set(headerRequestID, "api-1234_abcd")
	h.ServeHTTP(httptest.NewRecorder(), req)

	lines := logLines(t, buf)
	if len(lines) != 2 {
		t.Fatalf("got %d lines, want 2: %v", len(lines), lines)
	}
	for _, line := range lines {
		if line[logKeyRequestID] != "api-1234_abcd" {
			t.Errorf("line %v has request_id %v, want api-1234_abcd", line, line[logKeyRequestID])
		}
	}
	access := lines[1]
	if access["msg"] != "gateway: request" || access["status"] != float64(http.StatusTeapot) || access["path"] != "/v1/chunks/abc" {
		t.Errorf("access line = %v", access)
	}
}

func TestRequestLogReplacesBadID(t *testing.T) {
	cases := map[string]string{
		"missing":   "",
		"too long":  string(bytes.Repeat([]byte("a"), requestIDMaxLen+1)),
		"bad chars": "id with spaces",
	}
	for name, incoming := range cases {
		t.Run(name, func(t *testing.T) {
			buf := captureDefaultLog(t, slog.LevelDebug)
			h := withRequestLog(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
			req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
			if incoming != "" {
				req.Header.Set(headerRequestID, incoming)
			}
			h.ServeHTTP(httptest.NewRecorder(), req)
			lines := logLines(t, buf)
			if len(lines) != 1 {
				t.Fatalf("got %d lines, want 1", len(lines))
			}
			id, _ := lines[0][logKeyRequestID].(string)
			if !uuidV4.MatchString(id) {
				t.Errorf("request_id %q is not a version 4 UUID", id)
			}
		})
	}
}

func TestRequestLogSkipsAccessLineAboveDebug(t *testing.T) {
	buf := captureDefaultLog(t, slog.LevelInfo)
	h := withRequestLog(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if _, ok := w.(*statusRecorder); ok {
			t.Error("handler got the recorder although debug lines are off")
		}
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if buf.Len() != 0 {
		t.Errorf("wrote %q, want nothing", buf.String())
	}
}
