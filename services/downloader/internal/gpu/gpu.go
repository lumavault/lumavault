// Package gpu finds out which GPU features work on this machine by trying each one.
package gpu

import (
	"context"
	"fmt"
	"log/slog"
	"os/exec"
	"slices"
	"strings"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Support says which GPU features work.
type Support struct {
	// QuickSyncH264 is H.264 encoding with Intel Quick Sync.
	QuickSyncH264 bool
	// QuickSyncHEVC is 10-bit HEVC encoding with Intel Quick Sync.
	QuickSyncHEVC bool
	// Libplacebo is HDR to standard range tone-mapping with libplacebo.
	Libplacebo bool
}

// Probe tries each feature on a tiny generated clip and logs why any of them failed. It returns
// no error, because the downloader runs without a GPU too.
func Probe(ctx context.Context, log *slog.Logger) Support {
	return probe(ctx, log, checkTimeout)
}

func probe(ctx context.Context, log *slog.Logger, timeout time.Duration) Support {
	works := func(feature string, args []string) bool {
		if err := check(ctx, args, timeout); err != nil {
			log.Warn("gpu feature not working", "feature", feature, "err", err)
			return false
		}
		return true
	}
	return Support{
		QuickSyncH264: works("quick_sync_h264", quickSyncH264Args),
		QuickSyncHEVC: works("quick_sync_hevc", quickSyncHEVCArgs),
		Libplacebo:    works("libplacebo", libplaceboArgs),
	}
}

// check runs ffmpeg with args and throws the output away.
func check(ctx context.Context, args []string, timeout time.Duration) error {
	ctx, cancel := context.WithTimeoutCause(ctx, timeout, fmt.Errorf("no result within %s", timeout))
	defer cancel()
	args = slices.Concat([]string{"-hide_banner", "-nostdin", "-v", "error"}, args, []string{"-f", "null", "-"})
	out, err := exec.CommandContext(ctx, constants.FFmpegBinary, args...).CombinedOutput()
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	if err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
