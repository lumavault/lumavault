package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/core/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/core/internal/chunkstore"
	"github.com/lumavault/lumavault/core/internal/constants"
	"github.com/lumavault/lumavault/core/internal/metadata"
	"google.golang.org/protobuf/types/known/durationpb"
)

var listeningLine = regexp.MustCompile(`"msg":"listening","addr":"([^"]+)"`)

// startServer runs the server in the background and returns its base URL. Cleanup cancels
// the context and requires run to return nil.
func startServer(t *testing.T, args ...string) string {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	pr, pw := io.Pipe()
	done := make(chan error, 1)
	go func() {
		err := run(ctx, args, pw)
		pw.Close()
		done <- err
	}()

	addrCh := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(pr)
		for sc.Scan() {
			if m := listeningLine.FindStringSubmatch(sc.Text()); m != nil {
				select {
				case addrCh <- m[1]:
				default:
				}
			}
		}
	}()

	t.Cleanup(func() {
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("run returned %v after cancel", err)
			}
		case <-time.After(15 * time.Second):
			t.Error("run did not return after cancel")
		}
	})

	select {
	case addr := <-addrCh:
		return "http://" + addr
	case err := <-done:
		t.Fatalf("run exited before listening: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("server never logged its listen address")
	}
	return ""
}

func sha(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func chunkFile(dataDir, hash string) string {
	return filepath.Join(dataDir, chunkStoreSubdir, "chunks", hash[:2], hash[2:4], hash)
}

func TestRunLifecycle(t *testing.T) {
	dataDir := t.TempDir()
	base := startServer(t, "-insecure-no-auth", "-addr", "127.0.0.1:0", "-data-dir", dataDir, "-gc-interval", "0", "-free-space-reserve", "0")
	ctx := context.Background()

	res, err := http.Get(base + "/healthz")
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("healthz: %v %v", res, err)
	}
	res.Body.Close()
	res, err = http.Get(base + "/readyz")
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("readyz: %v %v", res, err)
	}
	res.Body.Close()

	// Plaintext HTTP/2 (h2c) client speaking binary gRPC.
	h2c := new(http.Protocols)
	h2c.SetUnencryptedHTTP2(true)
	grpcHTTP := &http.Client{Transport: &http.Transport{Protocols: h2c}}
	client := lumavaultv1connect.NewStorageServiceClient(
		connect.NewClient(connecthttp.NewTransport(grpcHTTP, base, connecthttp.WithGRPC())))

	data := bytes.Repeat([]byte("lumavault"), 300)
	parts := [][]byte{data[:1000], data[1000:2000], data[2000:]}
	var hashes []string
	for _, p := range parts {
		hashes = append(hashes, sha(p))
	}

	has, err := client.HasChunks(ctx, &lumavaultv1.HasChunksRequest{ChunkHashes: hashes})
	if err != nil || len(has.GetMissingChunkHashes()) != 3 {
		t.Fatalf("HasChunks over gRPC: %v %v", has, err)
	}
	for i, p := range parts {
		req, _ := http.NewRequest(http.MethodPut, base+"/v1/chunks/"+hashes[i], bytes.NewReader(p))
		res, err := http.DefaultClient.Do(req)
		if err != nil || res.StatusCode != http.StatusCreated {
			t.Fatalf("PUT chunk %d: %v %v", i, res, err)
		}
		res.Body.Close()
	}

	committed, err := client.CommitObject(ctx, &lumavaultv1.CommitObjectRequest{
		Namespace:      lumavaultv1.Namespace_NAMESPACE_PHOTOS,
		Filename:       "a.bin",
		SizeBytes:      uint64(len(data)),
		ChunkSizeBytes: 1000,
		Sha256Digest:   sha(data),
		ChunkHashes:    hashes,
	})
	if err != nil {
		t.Fatalf("CommitObject: %v", err)
	}
	id := committed.GetObject().GetId()

	res, err = http.Get(base + "/v1/stream/" + id)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || !bytes.Equal(body, data) {
		t.Fatalf("stream: status %d, %d bytes", res.StatusCode, len(body))
	}

	if _, err := client.DeleteObject(ctx, &lumavaultv1.DeleteObjectRequest{ObjectId: id}); err != nil {
		t.Fatalf("DeleteObject: %v", err)
	}

	for _, dir := range []string{
		filepath.Join(dataDir, chunkStoreSubdir, "chunks"),
		filepath.Join(dataDir, chunkStoreSubdir, "tmp"),
		filepath.Join(dataDir, metadataSubdir, "objects"),
	} {
		if _, err := os.Stat(dir); err != nil {
			t.Errorf("expected store directory %s: %v", dir, err)
		}
	}
}

func TestRunGarbageCollectsUnreferencedChunks(t *testing.T) {
	dataDir := t.TempDir()
	ctx := context.Background()

	// Seed the stores directly so the test controls chunk ages without racing uploads.
	cs, err := chunkstore.NewLocalChunkStore(filepath.Join(dataDir, chunkStoreSubdir))
	if err != nil {
		t.Fatal(err)
	}
	ms, err := metadata.NewLocalMetadataStore(filepath.Join(dataDir, metadataSubdir))
	if err != nil {
		t.Fatal(err)
	}
	orphan, kept := []byte("orphan chunk"), []byte("referenced chunk")
	for _, b := range [][]byte{orphan, kept} {
		if _, err := cs.PutChunk(ctx, sha(b), bytes.NewReader(b)); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := ms.CommitObject(ctx, &lumavaultv1.CommitObjectRequest{
		Namespace:      lumavaultv1.Namespace_NAMESPACE_GAMES,
		SizeBytes:      uint64(len(kept)),
		ChunkSizeBytes: uint32(len(kept)),
		Sha256Digest:   sha(kept),
		ChunkHashes:    []string{sha(kept)},
	}); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-48 * time.Hour)
	for _, b := range [][]byte{orphan, kept} {
		if err := os.Chtimes(chunkFile(dataDir, sha(b)), old, old); err != nil {
			t.Fatal(err)
		}
	}

	startServer(t, "-insecure-no-auth", "-addr", "127.0.0.1:0", "-data-dir", dataDir, "-gc-interval", "20ms", "-gc-grace-period", "24h", "-free-space-reserve", "0")

	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(chunkFile(dataDir, sha(orphan))); os.IsNotExist(err) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("GC never removed the unreferenced chunk")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := os.Stat(chunkFile(dataDir, sha(kept))); err != nil {
		t.Fatalf("GC removed a referenced chunk: %v", err)
	}
}

func TestRunEnvFallback(t *testing.T) {
	t.Setenv(envAddr, "127.0.0.1:0")
	t.Setenv(envDataDir, t.TempDir())
	t.Setenv(envGCInterval, "0")
	t.Setenv(envFreeSpaceReserve, "0")
	base := startServer(t, "-insecure-no-auth")
	res, err := http.Get(base + "/healthz")
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("healthz: %v %v", res, err)
	}
	res.Body.Close()
}

func TestRunConfigErrors(t *testing.T) {
	// Valid secrets and reserve, so each case fails on its own setting and not on a missing one.
	t.Setenv(envTicketSecret, strings.Repeat("s", 32))
	t.Setenv(envServiceKey, "key")
	t.Setenv(envFreeSpaceReserve, "0")
	dataDir := t.TempDir()
	cases := map[string][]string{
		"unknown flag":          {"-bogus"},
		"negative gc interval":  {"-gc-interval", "-1s"},
		"negative grace period": {"-gc-grace-period", "-1s"},
		"grace below minimum":   {"-gc-grace-period", "59m"},
		"bad duration":          {"-gc-interval", "soon"},
		"zero disk interval":    {"-disk-usage-interval", "0"},
		"negative pass length":  {"-integrity-pass-length", "-1h"},
		"bad reserve":           {"-free-space-reserve", "lots"},
		"bad reserve unit":      {"-free-space-reserve", "5PB"},
		"empty addr":            {"-addr", ""},
		"empty data dir":        {"-data-dir", ""},
		"extra argument":        {"serve"},
		"unlistenable addr":     {"-addr", "256.0.0.1:0", "-data-dir", dataDir},
	}
	for name, args := range cases {
		t.Run(name, func(t *testing.T) {
			if err := run(context.Background(), args, io.Discard); err == nil {
				t.Fatalf("run(%q) returned nil, want error", args)
			}
		})
	}

	t.Run("bad env reserve", func(t *testing.T) {
		t.Setenv(envFreeSpaceReserve, "-1GB")
		if err := run(context.Background(), nil, io.Discard); err == nil {
			t.Fatal("want error for bad env reserve")
		}
	})

	t.Run("bad env log level", func(t *testing.T) {
		t.Setenv(envLogLevel, "loud")
		if err := run(context.Background(), nil, io.Discard); err == nil {
			t.Fatal("want error for bad env log level")
		}
	})

	t.Run("bad env duration", func(t *testing.T) {
		t.Setenv(envGCGracePeriod, "forever")
		if err := run(context.Background(), nil, io.Discard); err == nil {
			t.Fatal("want error for bad env duration")
		}
	})

	t.Run("bad env pass length", func(t *testing.T) {
		t.Setenv(envIntegrityPassLength, "14d")
		if err := run(context.Background(), nil, io.Discard); err == nil {
			t.Fatal("want error for bad env pass length")
		}
	})
}

func TestOnDemandGC(t *testing.T) {
	dataDir := t.TempDir()
	ctx := context.Background()
	cs, err := chunkstore.NewLocalChunkStore(filepath.Join(dataDir, chunkStoreSubdir))
	if err != nil {
		t.Fatal(err)
	}
	orphan := []byte("dev gc orphan")
	if _, err := cs.PutChunk(ctx, sha(orphan), bytes.NewReader(orphan)); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * constants.MinGCGracePeriod)
	if err := os.Chtimes(chunkFile(dataDir, sha(orphan)), old, old); err != nil {
		t.Fatal(err)
	}
	base := startServer(t, "-insecure-no-auth", "-addr", "127.0.0.1:0", "-data-dir", dataDir, "-gc-interval", "0", "-free-space-reserve", "0")
	client := lumavaultv1connect.NewStorageServiceClient(
		connect.NewClient(connecthttp.NewTransport(http.DefaultClient, base)))

	// No object references the chunk, as after a wrong mount, so the sweep is refused.
	_, err = client.RunGarbageCollection(ctx, &lumavaultv1.RunGarbageCollectionRequest{
		GracePeriod: durationpb.New(constants.MinGCGracePeriod),
	})
	if connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("RunGarbageCollection with no objects: %v, want failed_precondition", err)
	}
	if _, err := os.Stat(chunkFile(dataDir, sha(orphan))); err != nil {
		t.Fatalf("refused sweep removed the chunk: %v", err)
	}

	res, err := client.RunGarbageCollection(ctx, &lumavaultv1.RunGarbageCollectionRequest{
		GracePeriod:     durationpb.New(constants.MinGCGracePeriod),
		AllowLargeSweep: true,
	})
	if err != nil {
		t.Fatalf("RunGarbageCollection with allow_large_sweep: %v", err)
	}
	if res.GetDeletedCount() != 1 {
		t.Fatalf("deleted_count = %d, want 1", res.GetDeletedCount())
	}
	if _, err := os.Stat(chunkFile(dataDir, sha(orphan))); !os.IsNotExist(err) {
		t.Fatalf("expected orphan chunk to be removed, stat err = %v", err)
	}
}

func TestFreeSpaceReserve(t *testing.T) {
	t.Setenv(envTicketSecret, strings.Repeat("s", 32))
	t.Setenv(envServiceKey, "key")
	// Empty counts as unset.
	t.Setenv(envFreeSpaceReserve, "")
	err := run(context.Background(), []string{"-data-dir", t.TempDir()}, io.Discard)
	if err == nil || !strings.Contains(err.Error(), envFreeSpaceReserve) || !strings.Contains(err.Error(), "-"+flagFreeSpaceReserve) {
		t.Fatalf("run without a reserve: %v; want an error naming %s and -%s", err, envFreeSpaceReserve, flagFreeSpaceReserve)
	}
	cfg, err := parseConfig([]string{"-data-dir", t.TempDir(), "-free-space-reserve", "0"})
	if err != nil || cfg.freeSpaceReserve != 0 {
		t.Fatalf("zero reserve = %d, %v; want 0", cfg.freeSpaceReserve, err)
	}
	t.Setenv(envFreeSpaceReserve, "2TB")
	cfg, err = parseConfig([]string{"-data-dir", t.TempDir()})
	if err != nil || cfg.freeSpaceReserve != 2e12 {
		t.Fatalf("env reserve = %d, %v; want 2e12", cfg.freeSpaceReserve, err)
	}
	cfg, err = parseConfig([]string{"-data-dir", t.TempDir(), "-free-space-reserve", "1GiB"})
	if err != nil || cfg.freeSpaceReserve != 1<<30 {
		t.Fatalf("flag reserve = %d, %v; want 1GiB", cfg.freeSpaceReserve, err)
	}
}

// The server walks the data directory at startup, so GetDiskUsage answers soon after listening.
func TestRunReportsDiskUsage(t *testing.T) {
	dataDir := t.TempDir()
	base := startServer(t, "-insecure-no-auth", "-addr", "127.0.0.1:0", "-data-dir", dataDir, "-gc-interval", "0", "-free-space-reserve", "1GB")
	client := lumavaultv1connect.NewStorageServiceClient(
		connect.NewClient(connecthttp.NewTransport(http.DefaultClient, base)))

	deadline := time.Now().Add(5 * time.Second)
	for {
		res, err := client.GetDiskUsage(context.Background(), &lumavaultv1.GetDiskUsageRequest{})
		if err == nil {
			if res.GetReserveBytes() != 1e9 || res.GetTotalBytes() == 0 || res.GetMeasuredAt() == nil {
				t.Fatalf("GetDiskUsage = %v", res)
			}
			return
		}
		if connect.CodeOf(err) != connect.CodeUnavailable || time.Now().After(deadline) {
			t.Fatalf("GetDiskUsage: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// startupLog runs the server until it logs its listen address and returns every line up to it.
func startupLog(t *testing.T, args ...string) string {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	pr, pw := io.Pipe()
	done := make(chan error, 1)
	go func() {
		err := run(ctx, args, pw)
		pw.Close()
		done <- err
	}()
	var lines strings.Builder
	sc := bufio.NewScanner(pr)
	for sc.Scan() {
		lines.WriteString(sc.Text() + "\n")
		if listeningLine.MatchString(sc.Text()) {
			break
		}
	}
	cancel()
	go io.Copy(io.Discard, pr)
	if err := <-done; err != nil {
		t.Fatalf("run: %v\n%s", err, lines.String())
	}
	return lines.String()
}

func TestStartupLogsReserve(t *testing.T) {
	base := []string{"-insecure-no-auth", "-addr", "127.0.0.1:0", "-data-dir", t.TempDir(), "-gc-interval", "0"}

	out := startupLog(t, append(base, "-free-space-reserve", "1GB")...)
	if !strings.Contains(out, `"free_space_reserve_bytes":1000000000`) {
		t.Fatalf("startup log does not show the reserve in bytes:\n%s", out)
	}
	if strings.Contains(out, "below the free-space reserve") {
		t.Fatalf("startup warned with a 1GB reserve:\n%s", out)
	}

	// No test disk has an exabyte free, so this reserve is always above free space.
	out = startupLog(t, append(base, "-free-space-reserve", "1000000TB")...)
	if !strings.Contains(out, "below the free-space reserve") || !strings.Contains(out, `"free_bytes":`) {
		t.Fatalf("startup did not warn that free space is below the reserve:\n%s", out)
	}
}

func TestStartupQuarantinesDamagedManifest(t *testing.T) {
	dataDir := t.TempDir()
	writeTruncatedManifest(t, dataDir, sha([]byte("first chunk")))
	args := []string{"-insecure-no-auth", "-addr", "127.0.0.1:0", "-data-dir", dataDir, "-gc-interval", "0", "-free-space-reserve", "0"}

	out := startupLog(t, args...)
	for _, want := range []string{"damaged manifest moved to quarantine", "11111111-1111-4111-8111-111111111111.pb", "chunk GC is paused"} {
		if !strings.Contains(out, want) {
			t.Fatalf("startup log lacks %q:\n%s", want, out)
		}
	}

	// A later startup no longer moves anything but still says GC is paused.
	out = startupLog(t, args...)
	if strings.Contains(out, "moved to quarantine") || !strings.Contains(out, "chunk GC is paused") {
		t.Fatalf("second startup log:\n%s", out)
	}
}

func TestTicketConfig(t *testing.T) {
	longSecret := strings.Repeat("s", 32)
	bad := map[string]struct {
		secret, key string
		args        []string
	}{
		"no secrets":                {"", "", nil},
		"short secret":              {"too-short", "key", nil},
		"secret without key":        {longSecret, "", nil},
		"key without secret":        {"", "key", nil},
		"opt-in with secrets":       {longSecret, "key", []string{"-insecure-no-auth", "-addr", "127.0.0.1:0"}},
		"opt-in with key only":      {"", "key", []string{"-insecure-no-auth", "-addr", "127.0.0.1:0"}},
		"opt-in on every interface": {"", "", []string{"-insecure-no-auth", "-addr", ":8080"}},
		"opt-in on a LAN address":   {"", "", []string{"-insecure-no-auth", "-addr", "192.168.1.10:8080"}},
	}
	for name, c := range bad {
		t.Run(name, func(t *testing.T) {
			t.Setenv(envTicketSecret, c.secret)
			t.Setenv(envServiceKey, c.key)
			args := append([]string{"-data-dir", t.TempDir()}, c.args...)
			if err := run(context.Background(), args, io.Discard); err == nil {
				t.Fatalf("run accepted secret %q, key %q, args %q", c.secret, c.key, c.args)
			}
		})
	}

	t.Run("missing secrets message", func(t *testing.T) {
		t.Setenv(envTicketSecret, "")
		t.Setenv(envServiceKey, "")
		err := run(context.Background(), []string{"-data-dir", t.TempDir()}, io.Discard)
		if err == nil || !strings.Contains(err.Error(), envTicketSecret) || !strings.Contains(err.Error(), "-insecure-no-auth") {
			t.Fatalf("error %v should name %s and -insecure-no-auth", err, envTicketSecret)
		}
	})

	// putStatus uploads one chunk without a ticket and returns the status code.
	putStatus := func(t *testing.T, base string) int {
		t.Helper()
		req, _ := http.NewRequest(http.MethodPut, base+"/v1/chunks/"+sha([]byte("x")), strings.NewReader("x"))
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}

	t.Run("checks on", func(t *testing.T) {
		t.Setenv(envTicketSecret, longSecret)
		t.Setenv(envServiceKey, "key")
		base := startServer(t, "-addr", "127.0.0.1:0", "-data-dir", t.TempDir(), "-gc-interval", "0", "-free-space-reserve", "0")
		if got := putStatus(t, base); got != http.StatusUnauthorized {
			t.Fatalf("PUT without a ticket: status %d, want 401", got)
		}
	})

	for _, addr := range []string{"127.0.0.1:0", "localhost:0"} {
		t.Run("opt-in on "+addr, func(t *testing.T) {
			t.Setenv(envTicketSecret, "")
			t.Setenv(envServiceKey, "")
			base := startServer(t, "-insecure-no-auth", "-addr", addr, "-data-dir", t.TempDir(), "-gc-interval", "0", "-free-space-reserve", "0")
			if got := putStatus(t, base); got != http.StatusCreated {
				t.Fatalf("PUT without a ticket: status %d, want 201", got)
			}
		})
	}
}

func TestIsLoopback(t *testing.T) {
	cases := map[string]bool{
		"127.0.0.1:8080":    true,
		"127.0.0.2:8080":    true,
		"localhost:8080":    true,
		"[::1]:8080":        true,
		":8080":             false,
		"0.0.0.0:8080":      false,
		"[::]:8080":         false,
		"192.168.1.10:8080": false,
		"nas.local:8080":    false,
		"127.0.0.1":         false,
	}
	for addr, want := range cases {
		if got := isLoopback(addr); got != want {
			t.Errorf("isLoopback(%q) = %v, want %v", addr, got, want)
		}
	}
}
