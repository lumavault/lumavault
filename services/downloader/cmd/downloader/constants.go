package main

import "time"

const (
	defaultAPIURL      = "http://localhost:4000"
	defaultGatewayURL  = "http://localhost:8080"
	defaultDir         = ".lumavault/downloader"
	defaultJobs        = 6
	defaultConversions = 1
	// Scratch space always left free, so the disk never fills completely.
	defaultDiskFloor = "50GiB"
	// 0 lets the OS pick a free port for BitTorrent peers.
	defaultTorrentPort = 0
	maxPort            = 65535
	// Matches RELAY_PORT in scripts/dev.sh, which the API's default relay link points at.
	defaultRelayPort        = 8081
	defaultPollInterval     = time.Second
	defaultProgressInterval = 15 * time.Second
	// gluetun's control server, reached over loopback because the downloader shares its network.
	defaultVPNControlURL = "http://127.0.0.1:8000"

	envAPIURL      = "LUMAVAULT_API_URL"
	envGatewayURL  = "LUMAVAULT_GATEWAY_URL"
	envDir         = "LUMAVAULT_DOWNLOADER_DIR"
	envJobs        = "LUMAVAULT_DOWNLOADER_JOBS"
	envConversions = "LUMAVAULT_DOWNLOADER_CONVERSIONS"
	envDiskFloor   = "LUMAVAULT_DOWNLOADER_DISK_FLOOR"
	envAllowList   = "LUMAVAULT_DOWNLOADER_ALLOW_LIST"
	envVPNControl  = "LUMAVAULT_DOWNLOADER_VPN_CONTROL_URL"
	envHomeIP      = "LUMAVAULT_DOWNLOADER_HOME_IP"
	envTorrentPort = "LUMAVAULT_DOWNLOADER_TORRENT_PORT"
	envRelayPort   = "LUMAVAULT_RELAY_PORT"
	envRelayFFmpeg = "LUMAVAULT_RELAY_FFMPEG_LIMIT"
	// One of debug, info, warn, or error, shared with the API and Gateway.
	envLogLevel = "LUMAVAULT_LOG_LEVEL"
	// Secrets come only from the environment, never flags, so they stay out of process lists.
	envAPIKey      = "LUMAVAULT_DOWNLOADER_API_KEY"
	envRelaySecret = "LUMAVAULT_RELAY_SECRET"
)

// The API and Gateway log this header, so one call can be followed across all three services.
const headerRequestID = "X-Request-Id"

// Size suffixes accepted by -disk-floor. Longest first, so GiB is not read as B.
var sizeUnits = []struct {
	suffix string
	bytes  uint64
}{
	{"TiB", 1 << 40},
	{"GiB", 1 << 30},
	{"MiB", 1 << 20},
	{"B", 1},
}
