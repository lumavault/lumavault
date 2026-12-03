// Command downloader claims Cinema download jobs from apps/api, stores each file on the
// Storage Gateway, and reports the result. Video bytes go straight to the Gateway, never
// through apps/api.
package main

import (
	"context"
	"log/slog"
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
	"github.com/lumavault/lumavault/services/downloader/internal/netguard"
	"github.com/lumavault/lumavault/services/downloader/internal/subtitles"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
	"github.com/lumavault/lumavault/services/downloader/internal/vpn"
	"github.com/lumavault/lumavault/services/downloader/internal/worker"
)

func main() {
	log := slog.New(slog.NewTextHandler(os.Stderr, nil))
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
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// The VPN is required: without a tunnel the downloader exits before claiming anything.
	tunnel := vpn.New(&http.Client{}, cfg.vpnControlURL, cfg.homeIP)
	if err := tunnel.WaitUp(ctx, constants.VPNStartupWait, constants.VPNStartupRetry); err != nil {
		log.Error("refusing to start without the VPN", "err", err)
		os.Exit(1)
	}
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
	fetcher := fetch.ByLocation{
		HTTPS:   fetch.HTTPS{Client: guard.Client(http.DefaultTransport.(*http.Transport))},
		Torrent: fetch.Torrent{Client: torrents},
	}

	// No client timeout: chunk uploads of large files can take minutes. RPCs set their own.
	httpClient := &http.Client{}
	storage := lumavaultv1connect.NewStorageServiceClient(connect.NewClient(connecthttp.NewTransport(httpClient, cfg.gatewayURL)))
	uploader := upload.New(storage, httpClient, cfg.gatewayURL)
	w := worker.New(
		api.New(httpClient, cfg.apiURL, cfg.apiKey),
		uploader,
		fetcher,
		convert.New(cfg.conversions),
		subtitles.New(api.NewIAM(httpClient, cfg.apiURL, cfg.apiKey), api.NewCinema(httpClient, cfg.apiURL, cfg.apiKey), uploader),
		tunnel,
		worker.Config{
			Jobs: cfg.jobs, Dir: cfg.dir, DiskCapBytes: cfg.diskCap,
			PollInterval: defaultPollInterval, ProgressInterval: defaultProgressInterval,
		},
		log,
	)

	log.Info("downloader started", "api", cfg.apiURL, "gateway", cfg.gatewayURL, "jobs", cfg.jobs, "conversions", cfg.conversions, "disk_cap_bytes", cfg.diskCap, "torrent_port", cfg.torrentPort)
	w.Run(ctx)
	log.Info("downloader stopped")
}
