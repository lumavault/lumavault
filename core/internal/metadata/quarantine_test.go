package metadata

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
	"google.golang.org/protobuf/proto"
)

// writeManifest writes raw bytes as objects/<name> under rootDir, as a crash or restore might.
func writeManifest(t *testing.T, rootDir, name string, raw []byte) {
	t.Helper()
	dir := filepath.Join(rootDir, objectsSubdir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name), raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

func marshalManifest(t *testing.T, obj *lumavaultv1.ObjectMetadata) []byte {
	t.Helper()
	raw, err := proto.Marshal(obj)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestLoadQuarantinesDamagedManifests(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	rootDir := t.TempDir()

	store, err := NewLocalMetadataStore(rootDir)
	if err != nil {
		t.Fatal(err)
	}
	good, _, err := store.CommitObject(ctx, &lumavaultv1.CommitObjectRequest{
		Namespace:      lumavaultv1.Namespace_NAMESPACE_CINEMA,
		SizeBytes:      30,
		ChunkSizeBytes: 10,
		Sha256Digest:   testHash("good"),
		ChunkHashes:    []string{testHash("g0"), testHash("g1"), testHash("g2")},
	})
	if err != nil {
		t.Fatal(err)
	}

	// A manifest cut off after its first chunk hash still parses, but its size needs three.
	truncated := proto.Clone(good).(*lumavaultv1.ObjectMetadata)
	truncated.Id = "11111111-1111-4111-8111-111111111111"
	truncated.ChunkHashes = []string{testHash("t0")}
	mismatched := proto.Clone(good).(*lumavaultv1.ObjectMetadata)
	mismatched.Id = "embedded-id"

	damaged := map[string][]byte{
		"22222222-2222-4222-8222-222222222222.pb": nil,
		"33333333-3333-4333-8333-333333333333.pb": {0xff, 0xff, 0xff, 0xff},
		truncated.Id + ".pb":                      marshalManifest(t, truncated),
		"wrong-filename.pb":                       marshalManifest(t, mismatched),
	}
	for name, raw := range damaged {
		writeManifest(t, rootDir, name, raw)
	}

	store, err = NewLocalMetadataStore(rootDir)
	if err != nil {
		t.Fatalf("startup with damaged manifests: %v", err)
	}
	if _, err := store.GetObject(ctx, good.Id); err != nil {
		t.Fatalf("good object not loaded: %v", err)
	}
	if _, err := store.GetObject(ctx, truncated.Id); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("truncated object: got %v, want ErrObjectNotFound", err)
	}
	if ref, _ := store.IsChunkReferenced(ctx, testHash("t0")); ref {
		t.Fatalf("chunk of a quarantined manifest counted as referenced")
	}

	report := store.DamagedAtLoad()
	if len(report) != len(damaged) {
		t.Fatalf("DamagedAtLoad has %d entries, want %d: %v", len(report), len(damaged), report)
	}
	for _, d := range report {
		if _, ok := damaged[filepath.Base(d.File)]; !ok || d.Reason == nil {
			t.Errorf("unexpected report entry %+v", d)
		}
		if _, err := os.Stat(d.File); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s still in objects folder: %v", d.File, err)
		}
		if _, err := os.Stat(d.MovedTo); err != nil {
			t.Errorf("%s not in quarantine: %v", d.MovedTo, err)
		}
	}
	names, err := store.QuarantinedManifests()
	if err != nil || len(names) != len(damaged) {
		t.Fatalf("QuarantinedManifests = %v, %v", names, err)
	}

	// The next startup loads cleanly but still reports the files set aside earlier.
	writeManifest(t, rootDir, "22222222-2222-4222-8222-222222222222.pb", nil)
	store, err = NewLocalMetadataStore(rootDir)
	if err != nil {
		t.Fatal(err)
	}
	if got := store.DamagedAtLoad(); len(got) != 1 || filepath.Dir(got[0].MovedTo) != store.QuarantineDir() {
		t.Fatalf("second startup DamagedAtLoad = %v", got)
	}
	names, err = store.QuarantinedManifests()
	if err != nil || len(names) != len(damaged)+1 {
		t.Fatalf("a repeated name overwrote an earlier quarantined copy: %v, %v", names, err)
	}
	if !slices.Contains(names, "22222222-2222-4222-8222-222222222222.pb") {
		t.Fatalf("original quarantined copy missing: %v", names)
	}
}

func TestLoadFailsWhenQuarantineSyncFails(t *testing.T) {
	t.Parallel()
	rootDir := t.TempDir()
	writeManifest(t, rootDir, "44444444-4444-4444-8444-444444444444.pb", nil)

	store := &LocalMetadataStore{
		objectsDir:    filepath.Join(rootDir, objectsSubdir),
		quarantineDir: filepath.Join(rootDir, quarantineSubdir),
		syncDir:       func(string) error { return errors.New("sync failed") },
		engine:        NewEngine(),
	}
	if err := os.MkdirAll(store.quarantineDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := store.loadFromDisk(); err == nil {
		t.Fatal("loadFromDisk succeeded although the quarantine move could not be made durable")
	}
}
