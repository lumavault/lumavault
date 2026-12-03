package vpn

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

const homeIP = "203.0.113.7"

// fakeGluetun serves the two control server routes the Checker reads.
func fakeGluetun(t *testing.T, status, publicIP string, code int) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+constants.VPNStatusPath, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(code)
		_, _ = w.Write([]byte(`{"status":"` + status + `"}`))
	})
	mux.HandleFunc("GET "+constants.VPNPublicIPPath, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"public_ip":"` + publicIP + `"}`))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func TestCheck(t *testing.T) {
	cases := []struct {
		name, status, publicIP string
		code                   int
		up                     bool
	}{
		{"tunnel up on another IP", "running", "185.1.2.3", http.StatusOK, true},
		{"tunnel stopped", "stopped", "185.1.2.3", http.StatusOK, false},
		{"public IP is home", "running", homeIP, http.StatusOK, false},
		{"public IP is home as IPv4-mapped", "running", "::ffff:" + homeIP, http.StatusOK, false},
		{"no public IP yet", "running", "", http.StatusOK, false},
		{"control server refuses", "running", "185.1.2.3", http.StatusUnauthorized, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := fakeGluetun(t, tc.status, tc.publicIP, tc.code)
			err := New(srv.Client(), srv.URL, netip.MustParseAddr(homeIP)).Check(context.Background())
			if tc.up && err != nil {
				t.Fatalf("Check() = %v, want nil", err)
			}
			if !tc.up && !errors.Is(err, ErrDown) {
				t.Fatalf("Check() = %v, want ErrDown", err)
			}
		})
	}
}

func TestCheckUnreachable(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	err := New(http.DefaultClient, srv.URL, netip.MustParseAddr(homeIP)).Check(context.Background())
	if !errors.Is(err, ErrDown) {
		t.Fatalf("Check() = %v, want ErrDown", err)
	}
}

func TestWaitUpGivesUp(t *testing.T) {
	srv := fakeGluetun(t, "stopped", "", http.StatusOK)
	c := New(srv.Client(), srv.URL, netip.MustParseAddr(homeIP))
	err := c.WaitUp(context.Background(), 50*time.Millisecond, 10*time.Millisecond)
	if !errors.Is(err, ErrDown) {
		t.Fatalf("WaitUp() = %v, want ErrDown", err)
	}
}
