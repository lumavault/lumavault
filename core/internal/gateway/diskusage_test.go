package gateway

import (
	"bytes"
	"context"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/core/internal/constants"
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
	h := newHarnessWith(t, []Option{WithDiskUsage(disk, 1), WithOnDemandGC(time.Hour, nil)})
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
	if before.GetReserveBytes() != 1 {
		t.Errorf("reserve_bytes = %d, want 1", before.GetReserveBytes())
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

	h.backdate(sha(pattern(size)), 2*constants.MinGCGracePeriod)
	if _, err := h.client.RunGarbageCollection(ctx, &lumavaultv1.RunGarbageCollectionRequest{GracePeriod: durationpb.New(constants.MinGCGracePeriod), AllowLargeSweep: true}); err != nil {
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

// Below the reserve, writes are refused but reads still work; writes resume once space frees up.
func TestFreeSpaceReserve(t *testing.T) {
	const reserve = 500e9
	disk := NewDiskMeter(t.TempDir())
	var free atomic.Uint64
	free.Store(reserve + 1)
	disk.statfs = func(string) (uint64, uint64, error) { return 2 * reserve, free.Load(), nil }
	setFree := func(n uint64) {
		free.Store(n)
		disk.free.Store(nil)
	}
	h := newHarnessWith(t, []Option{WithDiskUsage(disk, reserve)})
	ctx := context.Background()

	data := pattern(2500)
	obj := h.upload(data, 1000)
	_, dataHashes := split(data, 1000)
	next := pattern(3000)
	parts, hashes := split(next, 1000)

	setFree(reserve - 1)
	res, body := h.do(http.MethodPut, "/v1/chunks/"+sha(parts[0]), bytes.NewReader(parts[0]), nil)
	if res.StatusCode != http.StatusInsufficientStorage {
		t.Fatalf("PUT chunk below reserve: status %d body %s, want 507", res.StatusCode, body)
	}
	if !strings.Contains(string(body), errBelowReserve.Error()) {
		t.Errorf("PUT chunk below reserve: body %s", body)
	}
	_, err := h.client.CommitObject(ctx, commitReq(data, 1000, dataHashes))
	wantCode(t, err, connect.CodeResourceExhausted)

	res, got := h.do(http.MethodGet, "/v1/stream/"+obj.GetId(), nil, nil)
	if res.StatusCode != http.StatusOK || !bytes.Equal(got, data) {
		t.Fatalf("stream below reserve: status %d, %d bytes", res.StatusCode, len(got))
	}
	if _, err := h.client.GetObject(ctx, &lumavaultv1.GetObjectRequest{ObjectId: obj.GetId()}); err != nil {
		t.Fatalf("GetObject below reserve: %v", err)
	}

	setFree(reserve)
	for _, p := range parts {
		h.putChunk(p)
	}
	if _, err := h.client.CommitObject(ctx, commitReq(next, 1000, hashes)); err != nil {
		t.Fatalf("CommitObject at reserve: %v", err)
	}
}
