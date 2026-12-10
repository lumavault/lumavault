package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

func TestCheck(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+constants.VPNStatusPath, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":"running"}`))
	})
	mux.HandleFunc("GET "+constants.VPNPublicIPPath, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"public_ip":"185.1.2.3"}`))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	t.Setenv(envVPNControl, srv.URL)

	t.Setenv(envHomeIP, "203.0.113.7")
	if err := check(context.Background()); err != nil {
		t.Fatalf("check() = %v, want nil", err)
	}
	t.Setenv(envHomeIP, "185.1.2.3")
	if err := check(context.Background()); err == nil {
		t.Fatal("check() = nil with traffic leaving from the home IP")
	}
	t.Setenv(envHomeIP, "")
	if err := check(context.Background()); err == nil {
		t.Fatal("check() = nil without a home IP")
	}
}
