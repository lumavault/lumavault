package constants

import "time"

// After the VPN container restarts, the downloader is stuck in its old, dead network, where
// gluetun's control server never answers. Once it has not answered for VPNUnreachableLimit, the
// downloader exits so Docker starts it again on the new network.
const (
	VPNWatchInterval    = 5 * time.Second
	VPNUnreachableLimit = 30 * time.Second
)
