package upload

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"

	lumavaultv1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/fakegateway"
)

// Shared with sdk/web and the Swift SDK, so every client chunks a file the same way.
const vectorsPath = "../../../../sdk/testdata/chunk-vectors.json"

const testTicket = "upload-ticket"

type vectors struct {
	ChunkSizeRule []struct {
		SizeBytes      int64 `json:"sizeBytes"`
		ChunkSizeBytes int64 `json:"chunkSizeBytes"`
	} `json:"chunkSizeRule"`
	Files []struct {
		Name           string   `json:"name"`
		SizeBytes      int64    `json:"sizeBytes"`
		ChunkSizeBytes int64    `json:"chunkSizeBytes"`
		SHA256         string   `json:"sha256"`
		ChunkHashes    []string `json:"chunkHashes"`
	} `json:"files"`
}

func loadVectors(t *testing.T) vectors {
	t.Helper()
	raw, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// patternFile writes the vectors' pattern: byte i has value i mod 251.
func patternFile(t *testing.T, size int64) string {
	t.Helper()
	data := make([]byte, size)
	for i := range data {
		data[i] = byte(i % 251)
	}
	path := filepath.Join(t.TempDir(), "pattern.mkv")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestChunkSizeRuleMatchesVectors(t *testing.T) {
	for _, c := range loadVectors(t).ChunkSizeRule {
		if got := ChunkSizeFor(c.SizeBytes); got != c.ChunkSizeBytes {
			t.Errorf("ChunkSizeFor(%d) = %d, want %d", c.SizeBytes, got, c.ChunkSizeBytes)
		}
	}
}

func TestPlanFileMatchesVectors(t *testing.T) {
	for _, f := range loadVectors(t).Files {
		t.Run(f.Name, func(t *testing.T) {
			plan, err := PlanFile(patternFile(t, f.SizeBytes), nil)
			if err != nil {
				t.Fatal(err)
			}
			if plan.SizeBytes != f.SizeBytes || plan.ChunkSizeBytes != f.ChunkSizeBytes || plan.SHA256Digest != f.SHA256 {
				t.Fatalf("plan = %d/%d/%s, want %d/%d/%s", plan.SizeBytes, plan.ChunkSizeBytes, plan.SHA256Digest, f.SizeBytes, f.ChunkSizeBytes, f.SHA256)
			}
			if len(plan.ChunkHashes) != len(f.ChunkHashes) {
				t.Fatalf("got %d chunks, want %d", len(plan.ChunkHashes), len(f.ChunkHashes))
			}
			for i, h := range f.ChunkHashes {
				if plan.ChunkHashes[i] != h {
					t.Errorf("chunk %d = %s, want %s", i, plan.ChunkHashes[i], h)
				}
			}
		})
	}
}

// Shared with the Gateway, the API, and the SDKs, so every side binds a ticket to the same hash.
func TestManifestHashMatchesVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../../sdk/testdata/manifest-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Vectors []struct {
			Name               string   `json:"name"`
			SizeBytes          int64    `json:"sizeBytes"`
			ChunkSizeBytes     int64    `json:"chunkSizeBytes"`
			ThumbnailChunkHash string   `json:"thumbnailChunkHash"`
			ChunkHashes        []string `json:"chunkHashes"`
			ManifestHash       string   `json:"manifestHash"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Vectors) == 0 {
		t.Fatal("no manifest vectors")
	}
	for _, tc := range v.Vectors {
		if got := manifestHash(tc.SizeBytes, tc.ChunkSizeBytes, tc.ThumbnailChunkHash, tc.ChunkHashes); got != tc.ManifestHash {
			t.Errorf("%s: manifestHash = %s, want %s", tc.Name, got, tc.ManifestHash)
		}
		if tc.ThumbnailChunkHash != "" {
			continue
		}
		plan := Plan{SizeBytes: tc.SizeBytes, ChunkSizeBytes: tc.ChunkSizeBytes, ChunkHashes: tc.ChunkHashes}
		if got := plan.ManifestHash(); got != tc.ManifestHash {
			t.Errorf("%s: Plan.ManifestHash = %s, want %s", tc.Name, got, tc.ManifestHash)
		}
	}
}

func TestPlanFileRejectsEmptyFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "empty")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := PlanFile(path, nil); err == nil {
		t.Fatal("PlanFile accepted an empty file")
	}
}

func newUploader(g *fakegateway.Gateway) *Uploader {
	client := g.Server.Client()
	storage := lumavaultv1connect.NewStorageServiceClient(connect.NewClient(connecthttp.NewTransport(client, g.Server.URL)))
	return New(storage, client, g.Server.URL+"/")
}

// upload plans the file and stores it, as the downloader does.
func upload(t *testing.T, g *fakegateway.Gateway, path, ticket string) (string, error) {
	t.Helper()
	plan, err := PlanFile(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	return newUploader(g).Upload(context.Background(), path, plan, ticket)
}

func TestUploadStoresFileAndSkipsKnownChunks(t *testing.T) {
	g := fakegateway.New(testTicket)
	defer g.Server.Close()

	// Three chunks minus one byte, with the first chunk already stored.
	path := patternFile(t, 12582911)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	g.Seed(data[:4194304])

	id, err := upload(t, g, path, testTicket)
	if err != nil {
		t.Fatal(err)
	}
	obj, stored, ok := g.Object(id)
	if !ok {
		t.Fatalf("object %s not stored", id)
	}
	if !bytes.Equal(stored, data) {
		t.Fatal("stored bytes differ from the file")
	}
	if g.Puts() != 2 {
		t.Errorf("uploaded %d chunks, want 2", g.Puts())
	}
	if obj.GetNamespace() != lumavaultv1.Namespace_NAMESPACE_CINEMA || !obj.GetSkipDedup() || obj.GetFilename() != "pattern.mkv" {
		t.Errorf("commit = %v", obj)
	}
}

func TestUploadSendsRepeatedChunkOnce(t *testing.T) {
	g := fakegateway.New(testTicket)
	defer g.Server.Close()

	path := filepath.Join(t.TempDir(), "zeros.bin")
	if err := os.WriteFile(path, make([]byte, 2*4194304), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := upload(t, g, path, testTicket); err != nil {
		t.Fatal(err)
	}
	if g.Puts() != 1 {
		t.Errorf("uploaded %d chunks, want 1", g.Puts())
	}
}

func TestUploadFailsWithWrongTicket(t *testing.T) {
	g := fakegateway.New(testTicket)
	defer g.Server.Close()

	if _, err := upload(t, g, patternFile(t, 1000), "wrong"); err == nil {
		t.Fatal("upload succeeded with a wrong ticket")
	}
}

func TestUploadRefusedForSpaceIsErrNoSpace(t *testing.T) {
	g := fakegateway.New(testTicket)
	defer g.Server.Close()
	g.SetFull(true)

	path := patternFile(t, 1000)
	if _, err := upload(t, g, path, testTicket); !errors.Is(err, ErrNoSpace) {
		t.Fatalf("chunk refused with 507: err = %v, want ErrNoSpace", err)
	}

	// With every chunk already stored, the refusal comes from CommitObject instead.
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	g.Seed(data)
	if _, err := upload(t, g, path, testTicket); !errors.Is(err, ErrNoSpace) {
		t.Fatalf("commit refused with resource_exhausted: err = %v, want ErrNoSpace", err)
	}
}

func TestUploadOtherFailureIsNotErrNoSpace(t *testing.T) {
	g := fakegateway.New(testTicket)
	defer g.Server.Close()

	if _, err := upload(t, g, patternFile(t, 1000), "wrong"); err == nil || errors.Is(err, ErrNoSpace) {
		t.Fatalf("err = %v, want a failure that is not ErrNoSpace", err)
	}
}

// stallingGateway serves g, except that the first stalls PUTs read part of the body and then
// hang until the client gives up.
func stallingGateway(t *testing.T, g *fakegateway.Gateway, stalls int32) (*Uploader, *atomic.Int32) {
	t.Helper()
	var puts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut && puts.Add(1) <= stalls {
			_, _ = r.Body.Read(make([]byte, 1024))
			<-r.Context().Done()
			return
		}
		g.Server.Config.Handler.ServeHTTP(w, r)
	}))
	t.Cleanup(server.Close)
	client := server.Client()
	storage := lumavaultv1connect.NewStorageServiceClient(connect.NewClient(connecthttp.NewTransport(client, server.URL)))
	u := New(storage, client, server.URL)
	u.stall = 200 * time.Millisecond
	u.retryDelays = []time.Duration{10 * time.Millisecond, 10 * time.Millisecond, 10 * time.Millisecond}
	return u, &puts
}

func TestUploadRetriesAStalledChunk(t *testing.T) {
	g := fakegateway.New(testTicket)
	defer g.Server.Close()
	u, puts := stallingGateway(t, g, 2)

	path := patternFile(t, 1000)
	plan, err := PlanFile(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	id, err := u.Upload(context.Background(), path, plan, testTicket)
	if err != nil {
		t.Fatalf("upload after two stalls: %v", err)
	}
	if _, _, ok := g.Object(id); !ok {
		t.Fatalf("object %s not stored", id)
	}
	if got := puts.Load(); got != 3 {
		t.Errorf("sent the chunk %d times, want 3", got)
	}
}

func TestUploadGivesUpOnAChunkThatKeepsStalling(t *testing.T) {
	g := fakegateway.New(testTicket)
	defer g.Server.Close()
	u, puts := stallingGateway(t, g, 100)

	path := patternFile(t, 1000)
	plan, err := PlanFile(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := u.Upload(context.Background(), path, plan, testTicket); !errors.Is(err, ErrStalled) {
		t.Fatalf("err = %v, want ErrStalled", err)
	}
	if got := puts.Load(); got != 4 {
		t.Errorf("sent the chunk %d times, want 4 (one try and three retries)", got)
	}
}

func TestUploadReportsHashedAndStoredBytes(t *testing.T) {
	g := fakegateway.New(testTicket)
	defer g.Server.Close()
	// Three chunks minus one byte, with the first chunk already stored.
	const size = 12582911
	path := patternFile(t, size)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	g.Seed(data[:4194304])

	var hashed []int64
	plan, err := PlanFile(path, func(n int64) { hashed = append(hashed, n) })
	if err != nil {
		t.Fatal(err)
	}
	if want := []int64{4194304, 4194304, 4194303}; !slices.Equal(hashed, want) {
		t.Errorf("hashed %v, want %v", hashed, want)
	}
	var stored atomic.Int64
	var calls atomic.Int32
	ctx := WithProgress(context.Background(), func(n int64) {
		stored.Add(n)
		calls.Add(1)
	})
	if _, err := newUploader(g).Upload(ctx, path, plan, testTicket); err != nil {
		t.Fatal(err)
	}
	// One call for the chunk the Gateway had, then one per chunk sent.
	if stored.Load() != size || calls.Load() != 3 {
		t.Errorf("stored %d bytes in %d calls, want %d in 3", stored.Load(), calls.Load(), size)
	}
}
