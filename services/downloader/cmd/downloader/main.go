// Command downloader claims Cinema download jobs from apps/api, stores each file on the
// Storage Gateway, and reports the result. Video bytes go straight to the Gateway, never
// through apps/api.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"

	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/api"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/gpu"
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
	"github.com/lumavault/lumavault/services/downloader/internal/relay"
	"github.com/lumavault/lumavault/services/downloader/internal/subtitles"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
	"github.com/lumavault/lumavault/services/downloader/internal/vpn"
	"github.com/lumavault/lumavault/services/downloader/internal/worker"
)

func main() {
	level, err := logLevelFromEnv()
	if err != nil {
		slog.New(slog.NewJSONHandler(os.Stderr, nil)).Error("invalid config", "err", err)
		os.Exit(2)
	}
	log := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
	// Packages that log through the default logger write the same JSON lines.
	slog.SetDefault(log)
	cfg, err := parseConfig(os.Args[1:])
	if err != nil {
		log.Error("invalid config", "err", err)
		os.Exit(2)
	}
	if err := os.MkdirAll(cfg.dir, constants.JobDirPerm); err != nil {
		log.Error("could not create temp folder", "err", err)
		os.Exit(1)
	}

	if err := convert.CheckTools(); err != nil {
		log.Error("conversion tools missing", "err", err)
		os.Exit(1)
	}
	if err := convert.CheckOCRTools(); err != nil {
		log.Warn("picture subtitles will be left out", "err", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	gpuSupport := gpu.Probe(ctx, log)
	log.Info("gpu checked", "quick_sync_h264", gpuSupport.QuickSyncH264, "quick_sync_hevc", gpuSupport.QuickSyncHEVC, "libplacebo", gpuSupport.Libplacebo)
	// The VPN is required: without a tunnel the downloader exits before claiming anything.
	tunnel := vpn.New(&http.Client{}, cfg.vpnControlURL, cfg.homeIP)
	if err := tunnel.WaitUp(ctx, constants.VPNStartupWait, constants.VPNStartupRetry); err != nil {
		log.Error("refusing to start without the VPN", "err", err)
		os.Exit(1)
	}
	// A VPN container restart leaves this process in the old, dead network. Exiting once the
	// control server stays unreachable lets Docker start it again on the new one.
	ctx, vpnLost := context.WithCancelCause(ctx)
	defer vpnLost(nil)
	go func() {
		if err := tunnel.Watch(ctx, constants.VPNWatchInterval, constants.VPNUnreachableLimit); err != nil {
			vpnLost(err)
		}
	}()
	guard, err := netguard.New(cfg.allowList)
	if err != nil {
		log.Error("invalid allow-list", "err", err)
		os.Exit(2)
	}
	torrents, err := bittorrent.New(bittorrent.Config{Port: cfg.torrentPort, Dir: cfg.dir, Guard: guard, Log: log})
	if err != nil {
		log.Error("could not start the BitTorrent client", "err", err)
		os.Exit(1)
	}
	defer torrents.Close()
	player, err := relay.New([]byte(cfg.relaySecret), nil)
	if err != nil {
		log.Error("invalid relay secret", "err", err)
		os.Exit(2)
	}
	player.FFmpegLimit = cfg.relayFFmpegLimit
	// The relay port is published to the host outside the tunnel, so the player reaches it
	// through Caddy. The relay itself never logs requests, since their query strings hold tokens.
	listener, err := net.Listen("tcp", fmt.Sprintf(":%d", cfg.relayPort))
	if err != nil {
		log.Error("could not start the relay", "err", err)
		os.Exit(1)
	}
	relayServer := &http.Server{
		Handler:           player,
		ReadHeaderTimeout: constants.RelayReadHeaderTimeout,
		IdleTimeout:       constants.RelayIdleTimeout,
	}
	go func() {
		if err := relayServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("relay stopped", "err", err)
			stop()
		}
	}()
	// Streams run for hours, so shutdown closes them rather than waiting.
	defer relayServer.Close()
	fetcher := fetch.ByLocation{
		HTTPS:   fetch.HTTPS{Client: guard.Client(http.DefaultTransport.(*http.Transport))},
		Torrent: fetch.Torrent{Client: torrents, Relay: player},
	}

	// No client timeout: chunk uploads of large files can take minutes. RPCs set their own. This
	// client reaches only the API and Gateway, so the request id never goes to outside hosts.
	httpClient := &http.Client{Transport: requestIDTransport{base: http.DefaultTransport, log: log}}
	storage := lumavaultv1connect.NewStorageServiceClient(connect.NewClient(connecthttp.NewTransport(httpClient, cfg.gatewayURL)))
	uploader := upload.New(storage, httpClient, cfg.gatewayURL)
	w := worker.New(
		api.New(httpClient, cfg.apiURL, cfg.apiKey),
		uploader,
		fetcher,
		convert.New(cfg.conversions).WithGPU(gpuSupport, log),
		subtitles.New(api.NewIAM(httpClient, cfg.apiURL, cfg.apiKey), api.NewCinema(httpClient, cfg.apiURL, cfg.apiKey), uploader),
		tunnel,
		worker.Config{
			Jobs: cfg.jobs, Dir: cfg.dir, DiskFloorBytes: cfg.diskFloor,
			PollInterval: defaultPollInterval, ProgressInterval: defaultProgressInterval,
			Relay: player,
		},
		log,
	)

	log.Info("downloader started", "api", cfg.apiURL, "gateway", cfg.gatewayURL, "jobs", cfg.jobs, "conversions", cfg.conversions, "disk_floor_bytes", cfg.diskFloor, "torrent_port", cfg.torrentPort, "relay_port", cfg.relayPort, "relay_ffmpeg_limit", cfg.relayFFmpegLimit)
	w.Run(ctx)
	if err := context.Cause(ctx); errors.Is(err, vpn.ErrUnreachable) {
		log.Error("exiting so Docker restarts the downloader on the VPN's new network", "err", err)
		relayServer.Close()
		torrents.Close()
		os.Exit(1)
	}
	log.Info("downloader stopped")
}
