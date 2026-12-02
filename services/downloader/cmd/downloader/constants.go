package main

import "time"

const (
	defaultAPIURL           = "http://localhost:4000"
	defaultGatewayURL       = "http://localhost:8080"
	defaultDir              = ".lumavault/downloader"
	defaultJobs             = 6
	defaultPollInterval     = 10 * time.Second
	defaultProgressInterval = 15 * time.Second

	envAPIURL     = "LUMAVAULT_API_URL"
	envGatewayURL = "LUMAVAULT_GATEWAY_URL"
	envDir        = "LUMAVAULT_DOWNLOADER_DIR"
	envJobs       = "LUMAVAULT_DOWNLOADER_JOBS"
	envLocalFile  = "LUMAVAULT_DOWNLOADER_LOCAL_FILE"
	// Secrets come only from the environment, never flags, so they stay out of process lists.
	envToken = "LUMAVAULT_DOWNLOADER_TOKEN"
)
