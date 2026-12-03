// Package vpn asks gluetun, which owns the downloader's network, whether traffic leaves through
// the VPN tunnel. The downloader claims no job unless it does.
package vpn

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrDown marks a tunnel that is not up, or traffic that would leave from the home IP.
var ErrDown = errors.New("vpn is not up")

// Checker checks the tunnel through gluetun's control server.
type Checker struct {
	client     *http.Client
	controlURL string
	homeIP     netip.Addr
}

// New returns a Checker for the control server at controlURL. homeIP is the address traffic
// must never leave from.
func New(client *http.Client, controlURL string, homeIP netip.Addr) *Checker {
	return &Checker{client: client, controlURL: strings.TrimRight(controlURL, "/"), homeIP: homeIP.Unmap()}
}

// Check returns nil when the tunnel is running and the public IP is not the home IP.
func (c *Checker) Check(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, constants.VPNCheckTimeout)
	defer cancel()
	var status struct {
		Status string `json:"status"`
	}
	if err := c.get(ctx, constants.VPNStatusPath, &status); err != nil {
		return err
	}
	if status.Status != constants.VPNStatusUp {
		return fmt.Errorf("%w: tunnel status is %q", ErrDown, status.Status)
	}
	var ip struct {
		PublicIP string `json:"public_ip"`
	}
	if err := c.get(ctx, constants.VPNPublicIPPath, &ip); err != nil {
		return err
	}
	addr, err := netip.ParseAddr(ip.PublicIP)
	if err != nil {
		return fmt.Errorf("%w: no public IP yet", ErrDown)
	}
	if addr.Unmap() == c.homeIP {
		return fmt.Errorf("%w: public IP %s is the home IP", ErrDown, addr)
	}
	return nil
}

// WaitUp retries Check until it passes, wait runs out, or ctx ends, and returns the last error.
func (c *Checker) WaitUp(ctx context.Context, wait, retry time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	for {
		err := c.Check(ctx)
		if err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(retry):
		}
	}
}

func (c *Checker) get(ctx context.Context, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.controlURL+path, nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return fmt.Errorf("%w: control server unreachable: %w", ErrDown, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(res.Body, constants.MaxErrorBodyBytes))
		return fmt.Errorf("%w: %s returned %d: %s", ErrDown, path, res.StatusCode, body)
	}
	if err := json.NewDecoder(res.Body).Decode(out); err != nil {
		return fmt.Errorf("%w: %s: %w", ErrDown, path, err)
	}
	return nil
}
