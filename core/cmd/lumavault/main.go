// Command lumavault runs the LumaVault storage server: the Gateway over local chunk and
// metadata stores, plus a background chunk garbage collector and integrity check.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"

	"github.com/lumavault/lumavault/core/internal/chunkstore"
	"github.com/lumavault/lumavault/core/internal/gateway"
	"github.com/lumavault/lumavault/core/internal/metadata"
	"github.com/lumavault/lumavault/core/internal/ticket"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		newLogger(os.Stderr, slog.LevelInfo).Error("lumavault stopped", "err", err)
		os.Exit(1)
	}
}

// run serves until ctx is canceled, then shuts down gracefully. Logs go to stdout.
func run(ctx context.Context, args []string, stdout io.Writer) error {
	cfg, err := parseConfig(args)
	if err != nil {
		return err
	}
	log := newLogger(stdout, cfg.logLevel)
	// Request handlers log through the default logger, so it must write the same JSON lines.
	slog.SetDefault(log)

	chunks, err := chunkstore.NewLocalChunkStore(filepath.Join(cfg.dataDir, chunkStoreSubdir))
	if err != nil {
		return err
	}
	meta, err := metadata.NewLocalMetadataStore(filepath.Join(cfg.dataDir, metadataSubdir))
	if err != nil {
		return err
	}

	warnDamagedManifests(log, meta)

	var wg sync.WaitGroup
	gcCtx, stopGC := context.WithCancel(ctx)
	disk := gateway.NewDiskMeter(cfg.dataDir)
	gc := newGCCoordinator(gcCtx, chunks, meta, disk)
	defer func() {
		stopGC()
		wg.Wait()
		gc.wait()
	}()
	warnIfBelowReserve(log, disk, cfg.freeSpaceReserve)

	var opts []gateway.Option
	if cfg.insecureNoAuth {
		log.Warn("storage ticket checks are off because -" + flagInsecureNoAuth + " is set; use it only for local development and tests")
	} else {
		verifier, err := ticket.NewVerifier([]byte(cfg.ticketSecret))
		if err != nil {
			return err
		}
		opts = append(opts, gateway.WithTicketAuth(verifier, cfg.serviceKey))
	}
	opts = append(opts, gateway.WithOnDemandGC(cfg.gcGracePeriod, gc))
	opts = append(opts, gateway.WithDiskUsage(disk, cfg.freeSpaceReserve))
	opts = append(opts, gateway.WithReadinessProbe(cfg.dataDir))

	ln, err := net.Listen("tcp", cfg.addr)
	if err != nil {
		return err
	}
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)
	server := &http.Server{
		Handler:           gateway.NewHandler(meta, chunks, opts...),
		Protocols:         protocols,
		ReadHeaderTimeout: readHeaderTimeout,
		IdleTimeout:       idleTimeout,
	}

	wg.Go(func() { disk.Run(gcCtx, log, cfg.diskUsageInterval) })
	if cfg.gcInterval > 0 {
		wg.Go(func() { runGC(gcCtx, log, gc, cfg.gcInterval, cfg.gcGracePeriod) })
	}
	if cfg.integrityPassLength > 0 {
		integrity := newIntegrityCheck(log, chunks, cfg.dataDir, cfg.integrityPassLength)
		wg.Go(func() { integrity.run(gcCtx) })
	}

	serveErr := make(chan error, 1)
	go func() { serveErr <- server.Serve(ln) }()
	log.Info("listening", "addr", ln.Addr().String(), "data_dir", cfg.dataDir, "free_space_reserve_bytes", cfg.freeSpaceReserve)

	select {
	case err := <-serveErr:
		return err
	case <-ctx.Done():
	}

	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		return fmt.Errorf("shutdown: %w", err)
	}
	if err := <-serveErr; !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// newLogger writes JSON lines, each tagged with the request id when logged with a request context.
func newLogger(w io.Writer, level slog.Level) *slog.Logger {
	return slog.New(gateway.NewLogHandler(slog.NewJSONHandler(w, &slog.HandlerOptions{Level: level})))
}

// warnIfBelowReserve says at startup why uploads will be refused, instead of leaving only
// per-request errors. The Gateway still starts so reads and deletes can free space.
func warnIfBelowReserve(log *slog.Logger, disk *gateway.DiskMeter, reserve uint64) {
	free, err := disk.FreeBytes()
	if err != nil {
		log.Warn("could not read free disk space", "err", err)
		return
	}
	if free < reserve {
		log.Warn("free disk space is below the free-space reserve, so uploads are refused until space is freed or the reserve is lowered",
			"free_bytes", free, "free_space_reserve_bytes", reserve)
	}
}

// warnDamagedManifests names each manifest set aside at startup, and says GC is paused while
// any file, new or from an earlier run, is still in quarantine.
func warnDamagedManifests(log *slog.Logger, meta *metadata.LocalMetadataStore) {
	for _, d := range meta.DamagedAtLoad() {
		log.Warn("damaged manifest moved to quarantine; its object reads as not found until the file is repaired",
			"file", d.File, "moved_to", d.MovedTo, "reason", d.Reason)
	}
	names, err := meta.QuarantinedManifests()
	if err != nil {
		log.Warn("could not list quarantined manifests", "err", err)
		return
	}
	if len(names) > 0 {
		log.Warn("chunk GC is paused while damaged manifests are in quarantine; repair each and move it back to the objects folder, or delete it",
			"quarantine_dir", meta.QuarantineDir(), "files", names)
	}
}
