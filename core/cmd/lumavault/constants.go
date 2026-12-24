package main

import "time"

const (
	defaultAddr              = ":8080"
	defaultDataDir           = ".lumavault"
	defaultGCInterval        = time.Hour
	defaultGCGracePeriod     = 24 * time.Hour
	defaultDiskUsageInterval = 5 * time.Minute
	// One full integrity pass re-reads every stored chunk, spread evenly over this long.
	defaultIntegrityPassLength = 14 * 24 * time.Hour

	envAddr          = "LUMAVAULT_ADDR"
	envDataDir       = "LUMAVAULT_DATA_DIR"
	envGCInterval    = "LUMAVAULT_GC_INTERVAL"
	envGCGracePeriod = "LUMAVAULT_GC_GRACE_PERIOD"
	// The reserve has no default because it must fit the disk it protects. It also leaves room
	// for the downloader's remux scratch, which the Gateway never checks.
	envFreeSpaceReserve     = "LUMAVAULT_FREE_SPACE_RESERVE"
	flagFreeSpaceReserve    = "free-space-reserve"
	envDiskUsageInterval    = "LUMAVAULT_DISK_USAGE_INTERVAL"
	envIntegrityPassLength  = "LUMAVAULT_INTEGRITY_PASS_LENGTH"
	flagIntegrityPassLength = "integrity-pass-length"
	// One of debug, info, warn, or error. Unset means info.
	envLogLevel = "LUMAVAULT_LOG_LEVEL"
	// Secrets come only from the environment, never flags, so they stay out of process lists.
	envTicketSecret = "LUMAVAULT_TICKET_SECRET"
	envServiceKey   = "LUMAVAULT_SERVICE_KEY"
	// The no-auth switch is a flag, not an env var, so a copied dev env file can never turn checks off.
	flagInsecureNoAuth = "insecure-no-auth"

	chunkStoreSubdir = "chunkstore"
	metadataSubdir   = "metadata"
	// chunksSubdir is where the local chunk store keeps its chunks, inside chunkStoreSubdir.
	chunksSubdir = "chunks"

	// The integrity check keeps its place and findings in this file under the data folder.
	integritySubdir    = "integrity"
	integrityStateFile = "state.json"
	// integrityStateVersion changes when an older Gateway could misread the file. A file with
	// another version counts as unreadable.
	integrityStateVersion = 1
	// The kinds of damage a finding in the state file can name.
	integrityDamageChanged    = "changed"
	integrityDamageUnreadable = "unreadable"
	// integrityFloorBytesPerSecond is the slowest a pass reads, so a library that grows a lot
	// during a pass that started near empty still finishes.
	integrityFloorBytesPerSecond = 1 << 20
	// A crash loses at most this much progress, which the pass then checks again.
	integritySaveInterval = time.Minute
	// How long a pass that stopped on an error waits before going on from the same place.
	integrityRetryWait = time.Hour
	// This many unreadable chunks in a row stop the pass like an error. A fault that hits every
	// chunk the same way, such as the wrong file owner after a restore, reads no bytes and so
	// is never slowed down, and would list and log the whole store within seconds.
	integrityUnreadableRunLimit = 20

	// Streams can run for hours, so only header reads and idle keep-alives are bounded.
	readHeaderTimeout = 10 * time.Second
	idleTimeout       = 120 * time.Second
	shutdownTimeout   = 10 * time.Second
)
