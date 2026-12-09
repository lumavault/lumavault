// Command healthcheck is the Gateway image's Docker healthcheck. The image has no shell or
// HTTP tools, so this static binary asks the Gateway's GET /readyz and exits 0 when it answers
// 200, or 1 otherwise. Readiness rather than liveness, so a data folder that stops taking writes
// shows as unhealthy. It is built only by deploy/docker/gateway.Dockerfile.
package main

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"time"
)

const (
	// Same variable and default as the Gateway's listen address.
	envAddr     = "LUMAVAULT_ADDR"
	defaultAddr = ":8080"
	loopback    = "127.0.0.1"
	healthPath  = "/readyz"
	timeout     = 3 * time.Second
)

func main() {
	if err := check(); err != nil {
		fmt.Fprintln(os.Stderr, "healthcheck:", err)
		os.Exit(1)
	}
}

func check() error {
	addr := defaultAddr
	if v, ok := os.LookupEnv(envAddr); ok {
		addr = v
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("%s: %w", envAddr, err)
	}
	// A wildcard listen address is reached over loopback from inside the container.
	if ip := net.ParseIP(host); host == "" || (ip != nil && ip.IsUnspecified()) {
		host = loopback
	}
	client := http.Client{Timeout: timeout}
	res, err := client.Get("http://" + net.JoinHostPort(host, port) + healthPath)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s answered %s", healthPath, res.Status)
	}
	return nil
}
