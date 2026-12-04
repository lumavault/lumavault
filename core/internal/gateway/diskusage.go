package gateway

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"path/filepath"
	"sync/atomic"
	"syscall"
	"time"

	"connectrpc.com/connect/v2"
	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// DiskMeter measures how much disk space a data directory uses. The walk runs in the
// background so GetDiskUsage never touches every file on the request path.
type DiskMeter struct {
	dir  string
	last atomic.Pointer[diskWalk]
	kick chan struct{}
	// statfs reads filesystem size and free space; tests swap it for a fake.
	statfs func(dir string) (total, free uint64, err error)
	free   atomic.Pointer[freeReading]
}

type freeReading struct {
	bytes uint64
	at    time.Time
}

type diskWalk struct {
	bytes uint64
	at    time.Time
}

// NewDiskMeter returns a meter for dir. Nothing is measured until Measure or Run.
func NewDiskMeter(dir string) *DiskMeter {
	return &DiskMeter{dir: dir, kick: make(chan struct{}, 1), statfs: statfsBytes}
}

// Measure walks the directory now and stores the result. Files that vanish mid-walk, such
// as staging files or chunks removed by GC, are skipped.
func (m *DiskMeter) Measure(ctx context.Context) error {
	n, err := duBytes(ctx, m.dir)
	if err != nil {
		return err
	}
	m.last.Store(&diskWalk{bytes: n, at: time.Now()})
	return nil
}

// Refresh asks Run to walk again soon without waiting for the next interval.
func (m *DiskMeter) Refresh() {
	select {
	case m.kick <- struct{}{}:
	default:
	}
}

// Run walks once right away, then every interval and after each Refresh, until ctx ends.
func (m *DiskMeter) Run(ctx context.Context, log *slog.Logger, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		if err := m.Measure(ctx); err != nil && ctx.Err() == nil {
			log.Warn("disk usage walk failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-m.kick:
		}
	}
}

// lastWalk returns the latest result, or nil before the first walk finishes.
func (m *DiskMeter) lastWalk() *diskWalk {
	return m.last.Load()
}

// freeBytes returns free space, reusing a reading younger than freeSpaceCacheTTL so busy
// uploads do not call statfs on every request.
func (m *DiskMeter) freeBytes() (uint64, error) {
	if r := m.free.Load(); r != nil && time.Since(r.at) < freeSpaceCacheTTL {
		return r.bytes, nil
	}
	_, free, err := m.statfs(m.dir)
	if err != nil {
		return 0, err
	}
	m.free.Store(&freeReading{bytes: free, at: time.Now()})
	return free, nil
}

// duBytes sums allocated blocks under dir like du, counting each hard-linked inode once.
func duBytes(ctx context.Context, dir string) (uint64, error) {
	type inode struct{ dev, ino uint64 }
	seen := map[inode]bool{}
	var total uint64
	err := filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		info, err := d.Info()
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok {
			total += uint64(info.Size())
			return nil
		}
		if st.Nlink > 1 && !d.IsDir() {
			key := inode{uint64(st.Dev), st.Ino}
			if seen[key] {
				return nil
			}
			seen[key] = true
		}
		total += uint64(st.Blocks) * statBlockBytes
		return nil
	})
	return total, err
}

// statfsBytes returns the filesystem size and the space an unprivileged process can write.
func statfsBytes(dir string) (total, free uint64, err error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, 0, err
	}
	bsize := uint64(st.Bsize)
	return st.Blocks * bsize, st.Bavail * bsize, nil
}

// WithDiskUsage enables the GetDiskUsage RPC over meter's data directory, and refuses chunk
// uploads and commits once free space drops below reserveBytes.
func WithDiskUsage(meter *DiskMeter, reserveBytes uint64) Option {
	return func(g *gateway) {
		g.disk = meter
		g.reserveBytes = reserveBytes
	}
}

// GetDiskUsage reports disk size and free space live, and LumaVault's bytes from the last
// background walk. Service-key only.
func (g *gateway) GetDiskUsage(ctx context.Context, _ *lumavaultv1.GetDiskUsageRequest) (*lumavaultv1.GetDiskUsageResponse, error) {
	if err := g.requireService(ctx, "GetDiskUsage"); err != nil {
		return nil, err
	}
	if g.disk == nil {
		return nil, connect.NewError(connect.CodeFailedPrecondition, "disk usage reporting is not configured")
	}
	walk := g.disk.lastWalk()
	if walk == nil {
		return nil, connect.NewError(connect.CodeUnavailable, "disk usage has not been measured yet")
	}
	total, free, err := g.disk.statfs(g.disk.dir)
	if err != nil {
		return nil, toConnectError(ctx, err)
	}
	return &lumavaultv1.GetDiskUsageResponse{
		TotalBytes:     total,
		FreeBytes:      free,
		LumavaultBytes: walk.bytes,
		ReserveBytes:   g.reserveBytes,
		MeasuredAt:     timestamppb.New(walk.at),
	}, nil
}

// checkReserve returns errBelowReserve when free space is under the reserve. Reads, deletes
// and GC skip it so an operator can still free space on a full disk.
func (g *gateway) checkReserve() error {
	if g.disk == nil {
		return nil
	}
	free, err := g.disk.freeBytes()
	if err != nil {
		return err
	}
	if free < g.reserveBytes {
		return errBelowReserve
	}
	return nil
}
