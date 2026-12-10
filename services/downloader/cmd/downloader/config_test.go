package main

import (
	"slices"
	"testing"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

const testHomeIP = "203.0.113.7"

func setRequired(t *testing.T) {
	t.Helper()
	t.Setenv(envAPIKey, "secret")
	t.Setenv(envHomeIP, testHomeIP)
	t.Setenv(envRelaySecret, "relay-secret-0123456789abcdef0123")
}

func TestParseConfigDefaults(t *testing.T) {
	setRequired(t)
	cfg, err := parseConfig(nil)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.jobs != defaultJobs || cfg.conversions != defaultConversions || cfg.diskFloor != 50<<30 || cfg.apiURL != defaultAPIURL || cfg.gatewayURL != defaultGatewayURL || cfg.apiKey != "secret" ||
		cfg.vpnControlURL != defaultVPNControlURL || cfg.homeIP.String() != testHomeIP || cfg.relayPort != defaultRelayPort ||
		cfg.relayFFmpegLimit != constants.RelayFFmpegLimit {
		t.Errorf("cfg = %+v", cfg)
	}
}

func TestParseConfigFlagBeatsEnv(t *testing.T) {
	setRequired(t)
	t.Setenv(envJobs, "2")
	cfg, err := parseConfig([]string{"-jobs", "3"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.jobs != 3 {
		t.Errorf("jobs = %d, want 3", cfg.jobs)
	}
}

func TestParseConfigRejects(t *testing.T) {
	cases := map[string]struct {
		env  map[string]string
		args []string
	}{
		"missing API key":   {env: map[string]string{envAPIKey: ""}},
		"zero jobs":         {args: []string{"-jobs", "0"}},
		"bad jobs env":      {env: map[string]string{envJobs: "many"}},
		"bad api url":       {args: []string{"-api-url", "localhost:4000"}},
		"zero conversions":  {args: []string{"-conversions", "0"}},
		"bad disk floor":    {args: []string{"-disk-floor", "lots"}},
		"bad floor env":     {env: map[string]string{envDiskFloor: "-5GiB"}},
		"missing home ip":   {env: map[string]string{envHomeIP: ""}},
		"bad home ip":       {args: []string{"-home-ip", "home"}},
		"bad vpn url":       {args: []string{"-vpn-control-url", "127.0.0.1:8000"}},
		"port too high":     {args: []string{"-torrent-port", "70000"}},
		"bad port env":      {env: map[string]string{envTorrentPort: "any"}},
		"no relay secret":   {env: map[string]string{envRelaySecret: ""}},
		"short secret":      {env: map[string]string{envRelaySecret: "short"}},
		"zero relay port":   {args: []string{"-relay-port", "0"}},
		"zero ffmpeg limit": {env: map[string]string{envRelayFFmpeg: "0"}},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			setRequired(t)
			for k, v := range c.env {
				t.Setenv(k, v)
			}
			if _, err := parseConfig(c.args); err == nil {
				t.Fatal("parseConfig accepted it")
			}
		})
	}
}

func TestParseConfigTorrentPort(t *testing.T) {
	setRequired(t)
	cfg, err := parseConfig(nil)
	if err != nil || cfg.torrentPort != 0 {
		t.Fatalf("default port = %d, %v; want 0", cfg.torrentPort, err)
	}
	t.Setenv(envTorrentPort, "51413")
	if cfg, err = parseConfig(nil); err != nil || cfg.torrentPort != 51413 {
		t.Errorf("env port = %d, %v; want 51413", cfg.torrentPort, err)
	}
}

func TestParseConfigDiskFloorAndAllowList(t *testing.T) {
	setRequired(t)
	t.Setenv(envAllowList, " 127.0.0.1, ,cdn.lan ,10.0.0.0/8")
	cfg, err := parseConfig([]string{"-disk-floor", "512MiB"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.diskFloor != 512<<20 {
		t.Errorf("diskFloor = %d", cfg.diskFloor)
	}
	// A dedicated scratch disk may be filled to the brim.
	t.Setenv(envDiskFloor, "0")
	if cfg, err = parseConfig(nil); err != nil || cfg.diskFloor != 0 {
		t.Errorf("zero floor = %d, %v; want 0 accepted", cfg.diskFloor, err)
	}
	if want := []string{"127.0.0.1", "cdn.lan", "10.0.0.0/8"}; !slices.Equal(cfg.allowList, want) {
		t.Errorf("allowList = %v, want %v", cfg.allowList, want)
	}
}

func TestParseSize(t *testing.T) {
	for in, want := range map[string]uint64{"200GiB": 200 << 30, "1TiB": 1 << 40, "1024": 1024, "8 B": 8} {
		if got, err := parseSize(in); err != nil || got != want {
			t.Errorf("parseSize(%q) = %d, %v, want %d", in, got, err, want)
		}
	}
	if _, err := parseSize("99999999999TiB"); err == nil {
		t.Error("accepted an overflowing size")
	}
}
