package vpn

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync/atomic"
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
		_, _ = w.Write([]byte(`{"public_ip":"` + publicIP + `","country":"Netherlands","city":"Amsterdam","hostname":"exit.example"}`))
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

// The exit a good check saw is kept, and a failed check clears it.
func TestCheckKeepsExit(t *testing.T) {
	var status atomic.Value
	status.Store("running")
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+constants.VPNStatusPath, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":"` + status.Load().(string) + `"}`))
	})
	mux.HandleFunc("GET "+constants.VPNPublicIPPath, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"public_ip":"::ffff:185.1.2.3","country":"Netherlands","city":"Amsterdam"}`))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	c := New(srv.Client(), srv.URL, netip.MustParseAddr(homeIP))

	if got := c.Exit(); got != (Exit{}) {
		t.Fatalf("Exit() before any check = %+v, want empty", got)
	}
	if err := c.Check(context.Background()); err != nil {
		t.Fatalf("Check() = %v", err)
	}
	want := Exit{Country: "Netherlands", City: "Amsterdam", IP: "185.1.2.3"}
	if got := c.Exit(); got != want {
		t.Fatalf("Exit() = %+v, want %+v", got, want)
	}
	status.Store("stopped")
	if err := c.Check(context.Background()); err == nil {
		t.Fatal("Check() = nil with the tunnel stopped")
	}
	if got := c.Exit(); got != (Exit{}) {
		t.Fatalf("Exit() after a failed check = %+v, want empty", got)
	}
}

func TestCheckUnreachable(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	err := New(http.DefaultClient, srv.URL, netip.MustParseAddr(homeIP)).Check(context.Background())
	if !errors.Is(err, ErrDown) || !errors.Is(err, ErrUnreachable) {
		t.Fatalf("Check() = %v, want ErrDown and ErrUnreachable", err)
	}
}

// The dead network a VPN container restart leaves behind: nothing answers on the control port.
func TestWatchExitsWhenUnreachable(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	c := New(http.DefaultClient, srv.URL, netip.MustParseAddr(homeIP))
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	start := time.Now()
	err := c.Watch(ctx, 5*time.Millisecond, 50*time.Millisecond)
	if !errors.Is(err, ErrUnreachable) {
		t.Fatalf("Watch() = %v, want ErrUnreachable", err)
	}
	if elapsed := time.Since(start); elapsed < 50*time.Millisecond {
		t.Fatalf("Watch() returned after %v, before the limit", elapsed)
	}
}

// gluetun answering that the tunnel is down is not a dead network, so the downloader stays up.
func TestWatchKeepsRunningWhileTunnelDown(t *testing.T) {
	srv := fakeGluetun(t, "stopped", "", http.StatusOK)
	c := New(srv.Client(), srv.URL, netip.MustParseAddr(homeIP))
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if err := c.Watch(ctx, 5*time.Millisecond, 20*time.Millisecond); err != nil {
		t.Fatalf("Watch() = %v, want nil", err)
	}
}

// flakyTransport fails every other check, as if the control server came and went.
type flakyTransport struct {
	next   http.RoundTripper
	checks atomic.Int64
}

func (f *flakyTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Path == constants.VPNStatusPath && f.checks.Add(1)%2 == 1 {
		return nil, errors.New("connection refused")
	}
	return f.next.RoundTrip(req)
}

func TestWatchResetsWhenControlServerAnswers(t *testing.T) {
	srv := fakeGluetun(t, "running", "185.1.2.3", http.StatusOK)
	client := &http.Client{Transport: &flakyTransport{next: srv.Client().Transport}}
	c := New(client, srv.URL, netip.MustParseAddr(homeIP))
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if err := c.Watch(ctx, 5*time.Millisecond, 20*time.Millisecond); err != nil {
		t.Fatalf("Watch() = %v, want nil", err)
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
