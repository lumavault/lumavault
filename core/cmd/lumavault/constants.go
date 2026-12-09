package main

import "time"

const (
	defaultAddr          = ":8080"
	defaultDataDir       = ".lumavault"
	defaultGCInterval    = time.Hour
	defaultGCGracePeriod = 24 * time.Hour
	// The reserve leaves room for several remux downloads in the downloader's scratch folder.
	defaultFreeSpaceReserve  = "500GB"
	defaultDiskUsageInterval = 5 * time.Minute

	envAddr              = "LUMAVAULT_ADDR"
	envDataDir           = "LUMAVAULT_DATA_DIR"
	envGCInterval        = "LUMAVAULT_GC_INTERVAL"
	envGCGracePeriod     = "LUMAVAULT_GC_GRACE_PERIOD"
	envFreeSpaceReserve  = "LUMAVAULT_FREE_SPACE_RESERVE"
	envDiskUsageInterval = "LUMAVAULT_DISK_USAGE_INTERVAL"
	// Secrets come only from the environment, never flags, so they stay out of process lists.
	envTicketSecret = "LUMAVAULT_TICKET_SECRET"
	envServiceKey   = "LUMAVAULT_SERVICE_KEY"
	// The no-auth switch is a flag, not an env var, so a copied dev env file can never turn checks off.
	flagInsecureNoAuth = "insecure-no-auth"

	chunkStoreSubdir = "chunkstore"
	metadataSubdir   = "metadata"

	// Streams can run for hours, so only header reads and idle keep-alives are bounded.
	readHeaderTimeout = 10 * time.Second
	idleTimeout       = 120 * time.Second
	shutdownTimeout   = 10 * time.Second
)
