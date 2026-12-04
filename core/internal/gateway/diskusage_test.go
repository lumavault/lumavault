package gateway

import (
	"context"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
	"google.golang.org/protobuf/types/known/durationpb"
)

func TestGetDiskUsageNotConfigured(t *testing.T) {
	h := newHarness(t)
	_, err := h.client.GetDiskUsage(context.Background(), &lumavaultv1.GetDiskUsageRequest{})
	wantCode(t, err, connect.CodeFailedPrecondition)
}

func TestGetDiskUsageBeforeFirstWalk(t *testing.T) {
	h := newHarnessWith(t, []Option{WithDiskUsage(NewDiskMeter(t.TempDir()), 0)})
	_, err := h.client.GetDiskUsage(context.Background(), &lumavaultv1.GetDiskUsageRequest{})
	wantCode(t, err, connect.CodeUnavailable)
}

// The reported bytes follow a chunk put and its removal by GC, but only after a walk.
func TestGetDiskUsageAfterPutAndDelete(t *testing.T) {
	disk := NewDiskMeter("")
	h := newHarnessWith(t, []Option{WithDiskUsage(disk, 500e9), WithOnDemandGC(time.Hour, nil)})
	disk.dir = h.root
	ctx := context.Background()

	usage := func() *lumavaultv1.GetDiskUsageResponse {
		t.Helper()
		if err := disk.Measure(ctx); err != nil {
			t.Fatal(err)
		}
		res, err := h.client.GetDiskUsage(ctx, &lumavaultv1.GetDiskUsageRequest{})
		if err != nil {
			t.Fatalf("GetDiskUsage: %v", err)
		}
		return res
	}

	before := usage()
	if before.GetReserveBytes() != 500e9 {
		t.Errorf("reserve_bytes = %d, want 500e9", before.GetReserveBytes())
	}
	if before.GetTotalBytes() == 0 || before.GetFreeBytes() > before.GetTotalBytes() {
		t.Errorf("total_bytes = %d, free_bytes = %d", before.GetTotalBytes(), before.GetFreeBytes())
	}
	if before.GetMeasuredAt() == nil {
		t.Error("measured_at is unset")
	}

	const size = 1 << 20
	h.putChunk(pattern(size))
	stale, err := h.client.GetDiskUsage(ctx, &lumavaultv1.GetDiskUsageRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if stale.GetLumavaultBytes() != before.GetLumavaultBytes() {
		t.Errorf("lumavault_bytes changed without a walk: %d -> %d", before.GetLumavaultBytes(), stale.GetLumavaultBytes())
	}

	afterPut := usage()
	if afterPut.GetLumavaultBytes() < before.GetLumavaultBytes()+size {
		t.Errorf("after put: lumavault_bytes = %d, want at least %d", afterPut.GetLumavaultBytes(), before.GetLumavaultBytes()+size)
	}

	if _, err := h.client.RunGarbageCollection(ctx, &lumavaultv1.RunGarbageCollectionRequest{GracePeriod: durationpb.New(0)}); err != nil {
		t.Fatal(err)
	}
	afterDelete := usage()
	if afterDelete.GetLumavaultBytes() > afterPut.GetLumavaultBytes()-size {
		t.Errorf("after delete: lumavault_bytes = %d, want at most %d", afterDelete.GetLumavaultBytes(), afterPut.GetLumavaultBytes()-size)
	}
}

// LumaVault's bytes match du and the disk size matches df for the same directory.
func TestDiskUsageMatchesDuAndDf(t *testing.T) {
	for _, tool := range []string{"du", "df"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s not installed", tool)
		}
	}
	h := newHarness(t)
	h.putChunk(pattern(3 << 20))
	h.putChunk(pattern(1000))

	disk := NewDiskMeter(h.root)
	if err := disk.Measure(context.Background()); err != nil {
		t.Fatal(err)
	}
	duKiB := kibFields(t, "du", "-sk", h.root)[0]
	if got := (disk.lastWalk().bytes + 1023) / 1024; got != duKiB {
		t.Errorf("walk = %d KiB, du = %d KiB", got, duKiB)
	}

	total, free, err := statfsBytes(h.root)
	if err != nil {
		t.Fatal(err)
	}
	// df -Pk prints: filesystem, total KiB, used KiB, available KiB, ...
	df := kibFields(t, "df", "-Pk", h.root)
	if total/1024 != df[1] {
		t.Errorf("total = %d KiB, df = %d KiB", total/1024, df[1])
	}
	const slackKiB = 256 << 10 // other processes write to the same disk between the two reads
	if diff := int64(free/1024) - int64(df[3]); diff > slackKiB || diff < -slackKiB {
		t.Errorf("free = %d KiB, df = %d KiB", free/1024, df[3])
	}
}

// kibFields runs a command and parses every numeric field on its last line.
func kibFields(t *testing.T, name string, args ...string) map[int]uint64 {
	t.Helper()
	out, err := exec.Command(name, args...).Output()
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	fields := map[int]uint64{}
	for i, f := range strings.Fields(lines[len(lines)-1]) {
		if n, err := strconv.ParseUint(f, 10, 64); err == nil {
			fields[i] = n
		}
	}
	return fields
}
