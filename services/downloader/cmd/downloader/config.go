package main

import (
	"errors"
	"flag"
	"fmt"
	"math"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// config holds the downloader settings. Each flag falls back to its environment variable,
// then to the built-in default.
type config struct {
	apiURL     string
	gatewayURL string
	// apiKey is a downloader API key, which reaches only the RPCs the downloader calls.
	apiKey      string
	dir         string
	jobs        int
	conversions int
	// diskFloor is the scratch space jobs always leave free.
	diskFloor   uint64
	torrentPort int
	// allowList names hosts, IPs, or CIDR ranges links may reach even when private.
	allowList []string
	// vpnControlURL is gluetun's control server, which says whether the tunnel is up.
	vpnControlURL string
	// homeIP is the public IP traffic must never leave from.
	homeIP netip.Addr
	// relaySecret checks the Play now relay tokens apps/api signs.
	relaySecret string
	// relayPort is where the relay listens for the player, outside the VPN.
	relayPort int
	// relayFFmpegLimit caps how many player requests run ffmpeg at once.
	relayFFmpegLimit int
}

func parseConfig(args []string) (config, error) {
	var cfg config
	jobs, err := intFromEnv(envJobs, defaultJobs)
	if err != nil {
		return cfg, err
	}
	conversions, err := intFromEnv(envConversions, defaultConversions)
	if err != nil {
		return cfg, err
	}
	torrentPort, err := intFromEnv(envTorrentPort, defaultTorrentPort)
	if err != nil {
		return cfg, err
	}
	relayPort, err := intFromEnv(envRelayPort, defaultRelayPort)
	if err != nil {
		return cfg, err
	}
	relayFFmpegLimit, err := intFromEnv(envRelayFFmpeg, constants.RelayFFmpegLimit)
	if err != nil {
		return cfg, err
	}
	var diskFloor, allowList, homeIP string

	fs := flag.NewFlagSet("downloader", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&cfg.apiURL, "api-url", stringFromEnv(envAPIURL, defaultAPIURL), "apps/api base URL (env "+envAPIURL+")")
	fs.StringVar(&cfg.gatewayURL, "gateway-url", stringFromEnv(envGatewayURL, defaultGatewayURL), "Storage Gateway base URL (env "+envGatewayURL+")")
	fs.StringVar(&cfg.dir, "dir", stringFromEnv(envDir, defaultDir), "folder for per-job temp files (env "+envDir+")")
	fs.IntVar(&cfg.jobs, "jobs", jobs, "jobs to run at once (env "+envJobs+")")
	fs.IntVar(&cfg.conversions, "conversions", conversions, "conversions that copy the video, or read picture subtitles, to run at once, beside one that encodes video (env "+envConversions+")")
	fs.StringVar(&diskFloor, "disk-floor", stringFromEnv(envDiskFloor, defaultDiskFloor), "scratch disk space always left free, such as 50GiB, in B, MiB, GiB, TiB, or plain bytes; raise it to cover the Gateway's reserve when scratch shares the Gateway's disk (env "+envDiskFloor+")")
	fs.StringVar(&allowList, "allow-list", stringFromEnv(envAllowList, ""), "comma-separated hosts, IPs, or CIDR ranges links may reach even when private (env "+envAllowList+")")
	fs.StringVar(&cfg.vpnControlURL, "vpn-control-url", stringFromEnv(envVPNControl, defaultVPNControlURL), "gluetun control server URL (env "+envVPNControl+")")
	fs.StringVar(&homeIP, "home-ip", stringFromEnv(envHomeIP, ""), "home public IP, which traffic must never leave from (env "+envHomeIP+")")
	fs.IntVar(&cfg.torrentPort, "torrent-port", torrentPort, "BitTorrent peer listen port, 0 for any free port (env "+envTorrentPort+")")
	fs.IntVar(&cfg.relayPort, "relay-port", relayPort, "Play now relay listen port (env "+envRelayPort+")")
	fs.IntVar(&cfg.relayFFmpegLimit, "relay-ffmpeg-limit", relayFFmpegLimit, "HLS requests the relay runs ffmpeg for at once (env "+envRelayFFmpeg+")")
	if err := fs.Parse(args); err != nil {
		return cfg, err
	}
	if fs.NArg() > 0 {
		return cfg, fmt.Errorf("unexpected arguments: %v", fs.Args())
	}
	cfg.apiKey = os.Getenv(envAPIKey)
	cfg.relaySecret = os.Getenv(envRelaySecret)
	if cfg.diskFloor, err = parseSize(diskFloor); err != nil {
		return cfg, fmt.Errorf("-disk-floor: %w", err)
	}
	for _, entry := range strings.Split(allowList, ",") {
		if entry = strings.TrimSpace(entry); entry != "" {
			cfg.allowList = append(cfg.allowList, entry)
		}
	}

	if homeIP == "" {
		return cfg, errors.New("-home-ip is required: the downloader runs only behind the VPN")
	}
	if cfg.homeIP, err = netip.ParseAddr(strings.TrimSpace(homeIP)); err != nil {
		return cfg, fmt.Errorf("-home-ip: %w", err)
	}

	switch {
	case cfg.apiKey == "":
		return cfg, fmt.Errorf("%s is required: create a Downloader API key in the Portal's Super-Admin area", envAPIKey)
	case len(cfg.relaySecret) < constants.RelayMinSecretBytes:
		return cfg, fmt.Errorf("%s is required, at least %d bytes, and must match the API's", envRelaySecret, constants.RelayMinSecretBytes)
	case !isHTTPURL(cfg.apiURL):
		return cfg, errors.New("-api-url must be an http or https URL")
	case !isHTTPURL(cfg.gatewayURL):
		return cfg, errors.New("-gateway-url must be an http or https URL")
	case !isHTTPURL(cfg.vpnControlURL):
		return cfg, errors.New("-vpn-control-url must be an http or https URL")
	case cfg.dir == "":
		return cfg, errors.New("-dir must not be empty")
	case cfg.jobs < 1:
		return cfg, errors.New("-jobs must be at least 1")
	case cfg.conversions < 1:
		return cfg, errors.New("-conversions must be at least 1")
	case cfg.torrentPort < 0 || cfg.torrentPort > maxPort:
		return cfg, errors.New("-torrent-port must be between 0 and 65535")
	case cfg.relayPort < 1 || cfg.relayPort > maxPort:
		return cfg, errors.New("-relay-port must be between 1 and 65535")
	case cfg.relayFFmpegLimit < 1:
		return cfg, errors.New("-relay-ffmpeg-limit must be at least 1")
	}
	return cfg, nil
}

func intFromEnv(key string, fallback int) (int, error) {
	v, ok := os.LookupEnv(key)
	if !ok {
		return fallback, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", key, err)
	}
	return n, nil
}

// parseSize reads a size such as 200GiB, 512MiB, or a plain number of bytes.
func parseSize(s string) (uint64, error) {
	s = strings.TrimSpace(s)
	mult := uint64(1)
	for _, u := range sizeUnits {
		if strings.HasSuffix(s, u.suffix) {
			s, mult = strings.TrimSpace(strings.TrimSuffix(s, u.suffix)), u.bytes
			break
		}
	}
	n, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid size %q", s)
	}
	if n > math.MaxUint64/mult {
		return 0, fmt.Errorf("size %q is too large", s)
	}
	return n * mult, nil
}

func stringFromEnv(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	return fallback
}

func isHTTPURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}
