// Command healthcheck is the downloader image's Docker healthcheck. It runs the same VPN check
// the downloader runs before each claim and exits 0 when the tunnel is up and traffic does not
// leave from the home IP, or 1 otherwise. Docker does not restart an unhealthy container, so
// this only shows the state; the downloader exits by itself when the VPN's network is gone.
package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"os"
	"strings"

	"github.com/lumavault/lumavault/services/downloader/internal/vpn"
)

const (
	// Same variables and default as the downloader's -vpn-control-url and -home-ip.
	envVPNControl        = "LUMAVAULT_DOWNLOADER_VPN_CONTROL_URL"
	envHomeIP            = "LUMAVAULT_DOWNLOADER_HOME_IP"
	defaultVPNControlURL = "http://127.0.0.1:8000"
)

func main() {
	if err := check(context.Background()); err != nil {
		fmt.Fprintln(os.Stderr, "healthcheck:", err)
		os.Exit(1)
	}
}

func check(ctx context.Context) error {
	controlURL := defaultVPNControlURL
	if v, ok := os.LookupEnv(envVPNControl); ok {
		controlURL = v
	}
	homeIP := strings.TrimSpace(os.Getenv(envHomeIP))
	if homeIP == "" {
		return errors.New(envHomeIP + " is not set")
	}
	addr, err := netip.ParseAddr(homeIP)
	if err != nil {
		return fmt.Errorf("%s: %w", envHomeIP, err)
	}
	return vpn.New(&http.Client{}, controlURL, addr).Check(ctx)
}
