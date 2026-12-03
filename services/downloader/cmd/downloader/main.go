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
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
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

	var fetcher fetch.Fetcher = fetch.Unsupported{}
	if cfg.localFile != "" {
		fetcher = fetch.LocalFile{Path: cfg.localFile}
	} else {
		log.Warn("no local file set, so every job will fail until fetching exists", "env", envLocalFile)
	}

	// No client timeout: chunk uploads of large files can take minutes. RPCs set their own.
	httpClient := &http.Client{}
	storage := lumavaultv1connect.NewStorageServiceClient(connect.NewClient(connecthttp.NewTransport(httpClient, cfg.gatewayURL)))
	w := worker.New(
		api.New(httpClient, cfg.apiURL, cfg.token),
		upload.New(storage, httpClient, cfg.gatewayURL),
		fetcher,
		worker.Config{Jobs: cfg.jobs, Dir: cfg.dir, PollInterval: defaultPollInterval, ProgressInterval: defaultProgressInterval},
		log,
	)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log.Info("downloader started", "api", cfg.apiURL, "gateway", cfg.gatewayURL, "jobs", cfg.jobs)
	w.Run(ctx)
	log.Info("downloader stopped")
}
