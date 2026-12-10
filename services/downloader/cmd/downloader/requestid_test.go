package main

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

func TestRequestIDTransportSendsAndLogsTheSameID(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Header.Get(headerRequestID))
		w.WriteHeader(http.StatusAccepted)
	}))
	defer srv.Close()

	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	client := &http.Client{Transport: requestIDTransport{base: http.DefaultTransport, log: log}}

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/rpc/Claim", nil)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
	}
	if req.Header.Get(headerRequestID) != "" {
		t.Error("transport changed the caller's request")
	}
	if len(got) != 2 || got[0] == got[1] || !uuidV4.MatchString(got[0]) || !uuidV4.MatchString(got[1]) {
		t.Fatalf("server saw ids %q, want two distinct version 4 UUIDs", got)
	}

	lines := bytes.Split(bytes.TrimSpace(buf.Bytes()), []byte("\n"))
	if len(lines) != 2 {
		t.Fatalf("got %d log lines, want 2:\n%s", len(lines), buf.String())
	}
	for i, raw := range lines {
		var line map[string]any
		if err := json.Unmarshal(raw, &line); err != nil {
			t.Fatalf("line %q is not JSON: %v", raw, err)
		}
		if line["request_id"] != got[i] || line["path"] != "/rpc/Claim" || line["status"] != float64(http.StatusAccepted) {
			t.Errorf("line %d = %v, want request_id %s", i, line, got[i])
		}
	}
}

func TestLogLevelFromEnv(t *testing.T) {
	t.Setenv(envLogLevel, "")
	if level, err := logLevelFromEnv(); err != nil || level != slog.LevelInfo {
		t.Errorf("unset = %v, %v; want info", level, err)
	}
	t.Setenv(envLogLevel, "DEBUG")
	if level, err := logLevelFromEnv(); err != nil || level != slog.LevelDebug {
		t.Errorf("DEBUG = %v, %v; want debug", level, err)
	}
	t.Setenv(envLogLevel, "loud")
	if _, err := logLevelFromEnv(); err == nil {
		t.Error("loud: want error")
	}
}
