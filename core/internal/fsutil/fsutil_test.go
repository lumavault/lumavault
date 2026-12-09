package fsutil

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestSyncDir(t *testing.T) {
	dir := t.TempDir()
	if err := SyncDir(dir); err != nil {
		t.Fatalf("SyncDir(existing) = %v, want nil", err)
	}
	if err := SyncDir(filepath.Join(dir, "missing")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("SyncDir(missing) = %v, want ErrNotExist", err)
	}
}

func TestMkdirAllSyncsParentOfEachNewFolder(t *testing.T) {
	root := t.TempDir()
	var synced []string
	record := func(dir string) error {
		synced = append(synced, dir)
		return nil
	}

	deep := filepath.Join(root, "a", "b", "c")
	if err := MkdirAll(deep, 0o755, record); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	if info, err := os.Stat(deep); err != nil || !info.IsDir() {
		t.Fatalf("Stat(%s) = %v, %v; want a folder", deep, info, err)
	}
	want := []string{root, filepath.Join(root, "a"), filepath.Join(root, "a", "b")}
	if !reflect.DeepEqual(synced, want) {
		t.Fatalf("synced %v, want %v", synced, want)
	}

	// Existing folders are left alone and not synced.
	synced = nil
	if err := MkdirAll(deep, 0o755, record); err != nil {
		t.Fatalf("MkdirAll existing: %v", err)
	}
	if len(synced) != 0 {
		t.Fatalf("MkdirAll existing synced %v, want none", synced)
	}

	syncErr := errors.New("disk failing")
	err := MkdirAll(filepath.Join(root, "x"), 0o755, func(string) error { return syncErr })
	if !errors.Is(err, syncErr) {
		t.Fatalf("MkdirAll with failing sync = %v, want %v", err, syncErr)
	}
}
