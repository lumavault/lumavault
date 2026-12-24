package main

import (
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"time"

	"github.com/lumavault/lumavault/core/internal/bytesize"
	"github.com/lumavault/lumavault/core/internal/constants"
	"github.com/lumavault/lumavault/core/internal/ticket"
)

// config holds the server settings. Each flag falls back to its environment variable,
// then to the built-in default. The free-space reserve has no default.
type config struct {
	addr          string
	dataDir       string
	gcInterval    time.Duration
	gcGracePeriod time.Duration
	// freeSpaceReserve is the free space in bytes the Gateway holds back from uploads.
	freeSpaceReserve  uint64
	diskUsageInterval time.Duration
	// integrityPassLength is how long one full integrity pass takes. Zero turns the check off.
	integrityPassLength time.Duration
	// ticketSecret and serviceKey are required unless insecureNoAuth turns storage ticket checks off.
	ticketSecret   string
	serviceKey     string
	insecureNoAuth bool
	logLevel       slog.Level
}

func parseConfig(args []string) (config, error) {
	var cfg config
	gcInterval, err := durationFromEnv(envGCInterval, defaultGCInterval)
	if err != nil {
		return cfg, err
	}
	gcGrace, err := durationFromEnv(envGCGracePeriod, defaultGCGracePeriod)
	if err != nil {
		return cfg, err
	}

	diskInterval, err := durationFromEnv(envDiskUsageInterval, defaultDiskUsageInterval)
	if err != nil {
		return cfg, err
	}
	integrityPassLength, err := durationFromEnv(envIntegrityPassLength, defaultIntegrityPassLength)
	if err != nil {
		return cfg, err
	}
	// An empty value counts as unset, so a compose file passing an unset .env variable gets the clear error.
	reserveSet := os.Getenv(envFreeSpaceReserve) != ""
	if reserveSet {
		cfg.freeSpaceReserve, err = bytesize.Parse(os.Getenv(envFreeSpaceReserve))
		if err != nil {
			return cfg, fmt.Errorf("%s: %w", envFreeSpaceReserve, err)
		}
	}

	fs := flag.NewFlagSet("lumavault", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&cfg.addr, "addr", stringFromEnv(envAddr, defaultAddr), "TCP listen address (env "+envAddr+")")
	fs.StringVar(&cfg.dataDir, "data-dir", stringFromEnv(envDataDir, defaultDataDir), "root directory for chunk and metadata stores (env "+envDataDir+")")
	fs.DurationVar(&cfg.gcInterval, "gc-interval", gcInterval, "time between chunk GC sweeps, 0 disables GC (env "+envGCInterval+")")
	fs.DurationVar(&cfg.gcGracePeriod, "gc-grace-period", gcGrace, "minimum age before an unreferenced chunk can be deleted (env "+envGCGracePeriod+")")
	fs.DurationVar(&cfg.diskUsageInterval, "disk-usage-interval", diskInterval, "time between walks that measure the data directory's disk usage (env "+envDiskUsageInterval+")")
	fs.DurationVar(&cfg.integrityPassLength, flagIntegrityPassLength, integrityPassLength, "time one full integrity pass over every stored chunk takes, 0 turns the integrity check off (env "+envIntegrityPassLength+")")
	fs.Func(flagFreeSpaceReserve, "required: free disk space held back from uploads, such as 50GB, 200GiB, or 0 (env "+envFreeSpaceReserve+")", func(v string) error {
		n, err := bytesize.Parse(v)
		cfg.freeSpaceReserve = n
		reserveSet = true
		return err
	})
	fs.BoolVar(&cfg.insecureNoAuth, flagInsecureNoAuth, false, "run with storage ticket checks off, on a loopback address only, for local development and tests")
	if err := fs.Parse(args); err != nil {
		return cfg, err
	}
	if fs.NArg() > 0 {
		return cfg, fmt.Errorf("unexpected arguments: %v", fs.Args())
	}

	if v := os.Getenv(envLogLevel); v != "" {
		if err := cfg.logLevel.UnmarshalText([]byte(v)); err != nil {
			return cfg, fmt.Errorf("%s: %w", envLogLevel, err)
		}
	}

	cfg.ticketSecret = os.Getenv(envTicketSecret)
	cfg.serviceKey = os.Getenv(envServiceKey)

	if err := checkAuthConfig(cfg); err != nil {
		return cfg, err
	}
	if !reserveSet {
		return cfg, fmt.Errorf("%s must be set to the free disk space held back from uploads, such as 50GB or 0 (or pass -%s)", envFreeSpaceReserve, flagFreeSpaceReserve)
	}

	switch {
	case cfg.addr == "":
		return cfg, errors.New("-addr must not be empty")
	case cfg.dataDir == "":
		return cfg, errors.New("-data-dir must not be empty")
	case cfg.gcInterval < 0:
		return cfg, errors.New("-gc-interval must not be negative")
	case cfg.gcGracePeriod < constants.MinGCGracePeriod:
		return cfg, fmt.Errorf("-gc-grace-period must be at least %s", constants.MinGCGracePeriod)
	case cfg.diskUsageInterval <= 0:
		return cfg, errors.New("-disk-usage-interval must be positive")
	case cfg.integrityPassLength < 0:
		return cfg, errors.New("-" + flagIntegrityPassLength + " must not be negative")
	}
	return cfg, nil
}

// checkAuthConfig refuses any setup where storage ticket checks would be off by accident.
func checkAuthConfig(cfg config) error {
	if cfg.insecureNoAuth {
		if cfg.ticketSecret != "" || cfg.serviceKey != "" {
			return fmt.Errorf("-%s cannot be combined with %s or %s", flagInsecureNoAuth, envTicketSecret, envServiceKey)
		}
		if !isLoopback(cfg.addr) {
			return fmt.Errorf("-%s needs a loopback -addr such as 127.0.0.1:8080, got %q", flagInsecureNoAuth, cfg.addr)
		}
		return nil
	}
	switch {
	case cfg.ticketSecret == "" && cfg.serviceKey == "":
		return fmt.Errorf("%s and %s must be set (pass -%s to run without storage ticket checks, for local development and tests only)", envTicketSecret, envServiceKey, flagInsecureNoAuth)
	case cfg.ticketSecret == "":
		return fmt.Errorf("%s is required when %s is set", envTicketSecret, envServiceKey)
	case cfg.serviceKey == "":
		return fmt.Errorf("%s is required when %s is set", envServiceKey, envTicketSecret)
	case len(cfg.ticketSecret) < ticket.MinSecretBytes:
		return fmt.Errorf("%s must be at least %d bytes", envTicketSecret, ticket.MinSecretBytes)
	}
	return nil
}

// isLoopback reports whether addr only listens on this machine. An empty host listens everywhere.
func isLoopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func stringFromEnv(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	return fallback
}

func durationFromEnv(key string, fallback time.Duration) (time.Duration, error) {
	v, ok := os.LookupEnv(key)
	if !ok {
		return fallback, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", key, err)
	}
	return d, nil
}
