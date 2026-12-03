package netguard

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestIsNonPublic(t *testing.T) {
	private := []string{
		"127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1",
		"0.0.0.0", "::", "::1", "fc00::1", "fd12::1", "fe80::1", "::ffff:10.0.0.1", "2001:db8::1", "2002::1",
	}
	public := []string{"8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"}
	for _, s := range private {
		if !IsNonPublic(netip.MustParseAddr(s)) {
			t.Errorf("%s counted as public", s)
		}
	}
	for _, s := range public {
		if IsNonPublic(netip.MustParseAddr(s)) {
			t.Errorf("%s counted as private", s)
		}
	}
}

func TestAllowListEntries(t *testing.T) {
	g, err := New([]string{"10.0.0.0/8", " 192.168.1.5 ", "[::1]", "CDN.Example.com."})
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"10.9.9.9", "192.168.1.5", "::1", "8.8.8.8"} {
		if !g.AllowsAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s refused", s)
		}
	}
	if g.AllowsAddr(netip.MustParseAddr("192.168.1.6")) {
		t.Error("192.168.1.6 allowed")
	}
	if !g.hosts["cdn.example.com"] {
		t.Error("hostname entry not normalized")
	}
	if _, err := New([]string{"10.0.0.0/99"}); err == nil {
		t.Error("accepted a bad range")
	}
}

// guardFor returns a Guard whose lookups map names onto addresses, and a client trusting srv.
func guardFor(t *testing.T, srv *httptest.Server, allow []string, names map[string]string) *http.Client {
	t.Helper()
	g, err := New(allow)
	if err != nil {
		t.Fatal(err)
	}
	g.lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		a, ok := names[host]
		if !ok {
			return nil, fmt.Errorf("no such host %s", host)
		}
		return []netip.Addr{netip.MustParseAddr(a)}, nil
	}
	return g.Client(srv.Client().Transport.(*http.Transport))
}

func TestRefusesLinksToPrivateAddresses(t *testing.T) {
	var port string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/hop" {
			http.Redirect(w, r, "https://evil.example.com:"+port+"/file", http.StatusFound)
			return
		}
		_, _ = w.Write([]byte("ok"))
	}))
	defer srv.Close()
	port = srv.URL[len("https://127.0.0.1:"):]
	names := map[string]string{"cdn.example.com": "127.0.0.1", "evil.example.com": "127.0.0.1", "meta.example.com": "169.254.169.254"}

	cases := map[string]struct {
		allow []string
		url   string
		ok    bool
	}{
		"literal loopback":           {url: srv.URL + "/file"},
		"name resolving to loopback": {url: "https://cdn.example.com:" + port + "/file"},
		"metadata address":           {url: "https://meta.example.com:" + port + "/file"},
		"redirect to private":        {allow: []string{"cdn.example.com"}, url: "https://cdn.example.com:" + port + "/hop"},
		"allowed host":               {allow: []string{"cdn.example.com"}, url: "https://cdn.example.com:" + port + "/file", ok: true},
		"allowed address":            {allow: []string{"127.0.0.1"}, url: "https://evil.example.com:" + port + "/hop", ok: true},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			res, err := guardFor(t, srv, c.allow, names).Get(c.url)
			if c.ok {
				if err != nil {
					t.Fatal(err)
				}
				res.Body.Close()
				return
			}
			if err == nil {
				res.Body.Close()
				t.Fatal("request went through")
			}
			if !errors.Is(err, ErrBlocked) {
				t.Errorf("err = %v, want ErrBlocked", err)
			}
		})
	}
}

func TestRefusesRedirectToPlainHTTP(t *testing.T) {
	srv := httptest.NewTLSServer(http.RedirectHandler("http://cdn.example.com/file", http.StatusFound))
	defer srv.Close()
	_, err := guardFor(t, srv, []string{"127.0.0.1"}, nil).Get(srv.URL)
	if err == nil {
		t.Fatal("followed a redirect to http")
	}
}

func TestUDPSendsToPrivateAddressesAreRefused(t *testing.T) {
	target, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()

	for _, tc := range []struct {
		allow []string
		want  bool
	}{{nil, false}, {[]string{"127.0.0.1"}, true}} {
		g, err := New(tc.allow)
		if err != nil {
			t.Fatal(err)
		}
		pc, err := g.ListenPacket("udp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		_, err = pc.WriteTo([]byte("announce"), target.LocalAddr())
		pc.Close()
		if got := err == nil; got != tc.want {
			t.Errorf("allow %v: send allowed = %v (%v), want %v", tc.allow, got, err, tc.want)
		}
		if !tc.want && !errors.Is(err, ErrBlocked) {
			t.Errorf("allow %v: err = %v, want ErrBlocked", tc.allow, err)
		}
	}
}
