// Package netguard keeps stream links away from private network addresses. It checks every
// address a host resolves to and then connects to that checked address, so a second DNS answer
// cannot swap in a private one. The rules match the API's add-on client.
package netguard

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrBlocked marks a link refused because it reaches a non-public address.
var ErrBlocked = errors.New("link resolves to a private network address")

var (
	blockedIPv4       = mustPrefixes(constants.BlockedIPv4Subnets)
	globalIPv6        = netip.MustParsePrefix(constants.GlobalIPv6Subnet)
	blockedGlobalIPv6 = mustPrefixes(constants.BlockedGlobalIPv6Subnets)
)

// IsNonPublic reports whether an address is not reachable on the public internet.
func IsNonPublic(addr netip.Addr) bool {
	if addr.Is4() {
		return containsAny(blockedIPv4, addr)
	}
	return !globalIPv6.Contains(addr) || containsAny(blockedGlobalIPv6, addr)
}

// Guard decides which hosts and addresses links may reach.
type Guard struct {
	hosts    map[string]bool
	prefixes []netip.Prefix
	// lookup resolves a hostname. Tests swap it to map names onto local servers.
	lookup func(ctx context.Context, host string) ([]netip.Addr, error)
	dialer *net.Dialer
}

// New builds a Guard from allow-list entries: hostnames, whose every address is allowed, and
// single IPs or CIDR ranges, which are allowed even when private. Blank entries are skipped.
func New(allowList []string) (*Guard, error) {
	g := &Guard{
		hosts: map[string]bool{},
		lookup: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		},
		dialer: &net.Dialer{Timeout: constants.DialTimeout},
	}
	for _, raw := range allowList {
		entry := normalizeHost(raw)
		switch {
		case entry == "":
		case strings.Contains(entry, "/"):
			p, err := netip.ParsePrefix(entry)
			if err != nil {
				return nil, fmt.Errorf("invalid allow-list range %q: %w", raw, err)
			}
			g.prefixes = append(g.prefixes, p.Masked())
		default:
			if a, err := netip.ParseAddr(entry); err == nil {
				g.prefixes = append(g.prefixes, netip.PrefixFrom(a, a.BitLen()))
			} else {
				g.hosts[entry] = true
			}
		}
	}
	return g, nil
}

// AllowsAddr reports whether a link may connect to addr.
func (g *Guard) AllowsAddr(addr netip.Addr) bool {
	return !IsNonPublic(addr) || containsAny(g.prefixes, addr)
}

// DialContext resolves the host, refuses it when any of its addresses is not allowed, and
// connects to a checked address. It matches net.Dialer.DialContext.
func (g *Guard) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	addrs, err := g.resolve(ctx, host)
	if err != nil {
		return nil, err
	}
	var lastErr error
	for _, a := range addrs {
		conn, err := g.dialer.DialContext(ctx, network, net.JoinHostPort(a.String(), port))
		if err == nil {
			return conn, nil
		}
		lastErr = err
	}
	return nil, lastErr
}

// resolve returns the addresses to dial for host, or ErrBlocked.
func (g *Guard) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	host = normalizeHost(host)
	if a, err := netip.ParseAddr(host); err == nil {
		if !g.AllowsAddr(a) {
			return nil, fmt.Errorf("%w: %s", ErrBlocked, host)
		}
		return []netip.Addr{a}, nil
	}
	found, err := g.lookup(ctx, host)
	if err != nil {
		return nil, err
	}
	if len(found) == 0 {
		return nil, fmt.Errorf("no addresses for %s", host)
	}
	addrs := make([]netip.Addr, 0, len(found))
	for _, a := range found {
		// The resolver can hand back IPv4 answers in IPv4-mapped IPv6 form.
		a = a.Unmap()
		if !g.hosts[host] && !g.AllowsAddr(a) {
			return nil, fmt.Errorf("%w: %s resolves to %s", ErrBlocked, host, a)
		}
		addrs = append(addrs, a)
	}
	return addrs, nil
}

// Client returns an HTTP client that connects only through the Guard and follows only HTTPS
// redirects. It copies base, such as http.DefaultTransport, and drops its proxy, since a proxy
// would do its own unchecked DNS lookups.
func (g *Guard) Client(base *http.Transport) *http.Client {
	t := base.Clone()
	t.Proxy = nil
	t.DialContext = g.DialContext
	t.DialTLSContext = nil
	t.TLSHandshakeTimeout = constants.TLSHandshakeTimeout
	t.ResponseHeaderTimeout = constants.ResponseTimeout
	return &http.Client{Transport: t, CheckRedirect: checkRedirect}
}

// ListenPacket matches net.ListenPacket, for UDP tracker announces. The tracker client resolves
// the host itself, so the returned socket refuses each send to an address the Guard does not
// allow. Allow-list hostnames do not apply here, only IPs and ranges, since a send names no host.
func (g *Guard) ListenPacket(network, address string) (net.PacketConn, error) {
	pc, err := net.ListenPacket(network, address)
	if err != nil {
		return nil, err
	}
	return guardedPacketConn{PacketConn: pc, guard: g}, nil
}

type guardedPacketConn struct {
	net.PacketConn
	guard *Guard
}

func (c guardedPacketConn) WriteTo(p []byte, addr net.Addr) (int, error) {
	ap, err := netip.ParseAddrPort(addr.String())
	if err != nil {
		return 0, fmt.Errorf("%w: %s", ErrBlocked, addr)
	}
	if a := ap.Addr().Unmap(); !c.guard.AllowsAddr(a) {
		return 0, fmt.Errorf("%w: %s", ErrBlocked, a)
	}
	return c.PacketConn.WriteTo(p, addr)
}

func checkRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= constants.MaxRedirects {
		return fmt.Errorf("stopped after %d redirects", constants.MaxRedirects)
	}
	if req.URL.Scheme != constants.HTTPSScheme {
		return fmt.Errorf("refused a redirect to a %s link", req.URL.Scheme)
	}
	return nil
}

// normalizeHost lowercases a hostname and drops IPv6 brackets and a trailing root dot.
func normalizeHost(host string) string {
	h := strings.ToLower(strings.TrimSpace(host))
	h = strings.TrimSuffix(strings.TrimPrefix(h, "["), "]")
	return strings.TrimSuffix(h, ".")
}

func containsAny(prefixes []netip.Prefix, addr netip.Addr) bool {
	for _, p := range prefixes {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

func mustPrefixes(subnets []string) []netip.Prefix {
	out := make([]netip.Prefix, len(subnets))
	for i, s := range subnets {
		out[i] = netip.MustParsePrefix(s)
	}
	return out
}
