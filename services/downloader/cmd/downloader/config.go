package main

import (
	"errors"
	"flag"
	"fmt"
	"net/url"
	"os"
	"strconv"
)

// config holds the downloader settings. Each flag falls back to its environment variable,
// then to the built-in default.
type config struct {
	apiURL     string
	gatewayURL string
	// token is a Super-Admin session token, or an API key once those exist.
	token string
	dir   string
	jobs  int
	// localFile stands in for every candidate until real fetching exists.
	localFile string
}

func parseConfig(args []string) (config, error) {
	var cfg config
	jobs := defaultJobs
	if v, ok := os.LookupEnv(envJobs); ok {
		n, err := strconv.Atoi(v)
		if err != nil {
			return cfg, fmt.Errorf("%s: %w", envJobs, err)
		}
		jobs = n
	}

	fs := flag.NewFlagSet("downloader", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&cfg.apiURL, "api-url", stringFromEnv(envAPIURL, defaultAPIURL), "apps/api base URL (env "+envAPIURL+")")
	fs.StringVar(&cfg.gatewayURL, "gateway-url", stringFromEnv(envGatewayURL, defaultGatewayURL), "Storage Gateway base URL (env "+envGatewayURL+")")
	fs.StringVar(&cfg.dir, "dir", stringFromEnv(envDir, defaultDir), "folder for per-job temp files (env "+envDir+")")
	fs.IntVar(&cfg.jobs, "jobs", jobs, "jobs to run at once (env "+envJobs+")")
	fs.StringVar(&cfg.localFile, "local-file", stringFromEnv(envLocalFile, ""), "local file to store for every job until fetching exists (env "+envLocalFile+")")
	if err := fs.Parse(args); err != nil {
		return cfg, err
	}
	if fs.NArg() > 0 {
		return cfg, fmt.Errorf("unexpected arguments: %v", fs.Args())
	}
	cfg.token = os.Getenv(envToken)

	switch {
	case cfg.token == "":
		return cfg, fmt.Errorf("%s is required", envToken)
	case !isHTTPURL(cfg.apiURL):
		return cfg, errors.New("-api-url must be an http or https URL")
	case !isHTTPURL(cfg.gatewayURL):
		return cfg, errors.New("-gateway-url must be an http or https URL")
	case cfg.dir == "":
		return cfg, errors.New("-dir must not be empty")
	case cfg.jobs < 1:
		return cfg, errors.New("-jobs must be at least 1")
	}
	if cfg.localFile != "" {
		if _, err := os.Stat(cfg.localFile); err != nil {
			return cfg, fmt.Errorf("-local-file: %w", err)
		}
	}
	return cfg, nil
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
