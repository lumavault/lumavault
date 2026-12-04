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

	chunkStoreSubdir = "chunkstore"
	metadataSubdir   = "metadata"

	// Streams can run for hours, so only header reads and idle keep-alives are bounded.
	readHeaderTimeout = 10 * time.Second
	idleTimeout       = 120 * time.Second
	shutdownTimeout   = 10 * time.Second
)

// Byte size suffixes accepted by -free-space-reserve. Bare numbers are bytes.
var byteSizeUnits = map[string]float64{
	"":    1,
	"B":   1,
	"KB":  1e3,
	"MB":  1e6,
	"GB":  1e9,
	"TB":  1e12,
	"KIB": 1 << 10,
	"MIB": 1 << 20,
	"GIB": 1 << 30,
	"TIB": 1 << 40,
}
