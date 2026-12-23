package chunkstore

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
	"time"
)

// putChunks stores n distinct chunks of size bytes each and returns their hashes in name order.
func putChunks(t *testing.T, store *LocalChunkStore, n, size int) []string {
	t.Helper()
	hashes := make([]string, n)
	for i := range n {
		payload := bytes.Repeat([]byte{byte(i)}, size)
		copy(payload, fmt.Appendf(nil, "chunk-%d", i))
		hashes[i] = sha256Hex(payload)
		if _, err := store.PutChunk(context.Background(), hashes[i], bytes.NewReader(payload)); err != nil {
			t.Fatalf("PutChunk failed: %v", err)
		}
	}
	slices.Sort(hashes)
	return hashes
}

// putSiblingChunks stores two chunks whose names start with the same shared characters and
// returns their hashes in name order. Four shared characters put them in one shard folder,
// two in one top folder.
func putSiblingChunks(t *testing.T, store *LocalChunkStore, shared int) (string, string) {
	t.Helper()
	byFolder := map[string][]byte{}
	for i := 0; ; i++ {
		payload := fmt.Appendf(nil, "sibling-%d", i)
		hash := sha256Hex(payload)
		other, ok := byFolder[hash[:shared]]
		if !ok {
			byFolder[hash[:shared]] = payload
			continue
		}
		pair := []string{sha256Hex(other), hash}
		for j, p := range [][]byte{other, payload} {
			if _, err := store.PutChunk(context.Background(), pair[j], bytes.NewReader(p)); err != nil {
				t.Fatalf("PutChunk failed: %v", err)
			}
		}
		slices.Sort(pair)
		return pair[0], pair[1]
	}
}

// verifyAll runs one unpaced pass from after and returns every check in visit order.
func verifyAll(t *testing.T, store *LocalChunkStore, after string) []ChunkCheck {
	t.Helper()
	var checks []ChunkCheck
	if _, err := store.VerifyChunks(context.Background(), after, 0, func(c ChunkCheck) error {
		checks = append(checks, c)
		return nil
	}); err != nil {
		t.Fatalf("VerifyChunks failed: %v", err)
	}
	return checks
}

func checkedHashes(checks []ChunkCheck) []string {
	hashes := make([]string, len(checks))
	for i, c := range checks {
		hashes[i] = c.Hash
	}
	return hashes
}

func TestVerifyChunksReportsOnlyTheChangedChunk(t *testing.T) {
	store := newTestStore(t)
	hashes := putChunks(t, store, 8, 4096)
	rotten := hashes[3]

	raw, err := os.ReadFile(store.chunkPath(rotten))
	if err != nil {
		t.Fatalf("ReadFile failed: %v", err)
	}
	raw[len(raw)/2] ^= 0x01
	if err := os.WriteFile(store.chunkPath(rotten), raw, 0o644); err != nil {
		t.Fatalf("WriteFile failed: %v", err)
	}

	checks := verifyAll(t, store, "")
	if got := checkedHashes(checks); !slices.Equal(got, hashes) {
		t.Fatalf("checked %v, want every chunk in name order %v", got, hashes)
	}
	for _, c := range checks {
		want := ChunkIntact
		if c.Hash == rotten {
			want = ChunkChanged
		}
		if c.Damage != want || c.Err != nil || c.Bytes != 4096 {
			t.Errorf("chunk %s: damage %d, err %v, bytes %d; want damage %d, no err, 4096 bytes", c.Hash, c.Damage, c.Err, c.Bytes, want)
		}
	}
}

func TestVerifyChunksReportsAnUnreadableChunk(t *testing.T) {
	store := newTestStore(t)
	hashes := putChunks(t, store, 3, 64)
	broken := hashes[1]

	// A folder in place of the file opens fine and then fails every read, like a bad sector.
	if err := os.Remove(store.chunkPath(broken)); err != nil {
		t.Fatalf("Remove failed: %v", err)
	}
	if err := os.Mkdir(store.chunkPath(broken), 0o755); err != nil {
		t.Fatalf("Mkdir failed: %v", err)
	}

	checks := verifyAll(t, store, "")
	if got := checkedHashes(checks); !slices.Equal(got, hashes) {
		t.Fatalf("checked %v, want every chunk in name order %v", got, hashes)
	}
	for _, c := range checks {
		if c.Hash != broken {
			if c.Damage != ChunkIntact {
				t.Errorf("chunk %s: damage %d, want intact", c.Hash, c.Damage)
			}
			continue
		}
		if c.Damage != ChunkUnreadable || c.Err == nil {
			t.Errorf("broken chunk: damage %d, err %v; want unreadable with the disk error", c.Damage, c.Err)
		}
	}
}

func TestVerifyChunksResumesAfterTheLastCheckedChunk(t *testing.T) {
	store := newTestStore(t)
	hashes := putChunks(t, store, 40, 64)
	sibling, second := putSiblingChunks(t, store, 4)
	hashes = append(hashes, sibling, second)
	slices.Sort(hashes)
	stop := errors.New("stop")

	for _, cancel := range []bool{false, true} {
		ctx, cancelCtx := context.WithCancel(context.Background())
		var seen []string
		last, err := store.VerifyChunks(ctx, "", 0, func(c ChunkCheck) error {
			if len(seen) == 15 {
				// Stopping from visit rejects this chunk; cancelling accepts it and stops after.
				if !cancel {
					return stop
				}
				cancelCtx()
			}
			seen = append(seen, c.Hash)
			return nil
		})
		cancelCtx()
		if cancel && !errors.Is(err, context.Canceled) || !cancel && !errors.Is(err, stop) {
			t.Fatalf("cancel=%v: VerifyChunks err = %v", cancel, err)
		}
		if last != seen[len(seen)-1] {
			t.Fatalf("cancel=%v: last = %s, want the last accepted chunk %s", cancel, last, seen[len(seen)-1])
		}

		seen = append(seen, checkedHashes(verifyAll(t, store, last))...)
		if !slices.Equal(seen, hashes) {
			t.Fatalf("cancel=%v: two passes checked %d chunks, want each of %d once in order", cancel, len(seen), len(hashes))
		}
	}

	// Resuming inside a shard folder still checks the chunks after it in that folder.
	rest := hashes[slices.Index(hashes, sibling)+1:]
	if got := checkedHashes(verifyAll(t, store, sibling)); !slices.Equal(got, rest) {
		t.Fatalf("resuming after %s checked %v, want %v", sibling, got, rest)
	}

	if got := verifyAll(t, store, hashes[len(hashes)-1]); len(got) != 0 {
		t.Fatalf("resuming after the last chunk checked %d chunks, want none", len(got))
	}
}

func TestVerifyChunksHoldsTheGivenSpeed(t *testing.T) {
	store := newTestStore(t)
	putChunks(t, store, 4, 1024)

	started := time.Now()
	if _, err := store.VerifyChunks(context.Background(), "", 16<<10, func(ChunkCheck) error { return nil }); err != nil {
		t.Fatalf("VerifyChunks failed: %v", err)
	}
	// 4 KiB at 16 KiB per second.
	if took := time.Since(started); took < 250*time.Millisecond {
		t.Fatalf("pass took %s, want at least 250ms", took)
	}

	// A cancelled pass does not sit out the wait for the chunk it just read.
	ctx, cancel := context.WithCancel(context.Background())
	started = time.Now()
	_, err := store.VerifyChunks(ctx, "", 1, func(ChunkCheck) error {
		cancel()
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("VerifyChunks err = %v, want context.Canceled", err)
	}
	if took := time.Since(started); took > 5*time.Second {
		t.Fatalf("cancelled pass took %s, want it to stop at once", took)
	}
}

func TestVerifyChunksSkipsVanishedChunksAndStrayFiles(t *testing.T) {
	store := newTestStore(t)
	hashes := putChunks(t, store, 6, 64)
	first, doomed := putSiblingChunks(t, store, 4)

	// One stray file beside the chunks, one beside each level of shard folders.
	leaf := filepath.Dir(store.chunkPath(hashes[0]))
	for _, stray := range []string{
		store.chunkPath(hashes[0]) + ".bak",
		filepath.Join(filepath.Dir(leaf), "not-a-chunk"),
		filepath.Join(store.chunksDir, "not-a-chunk"),
	} {
		if err := os.WriteFile(stray, []byte("x"), 0o644); err != nil {
			t.Fatalf("WriteFile failed: %v", err)
		}
	}

	// A chunk name filed under another chunk's folder must not get that chunk checked twice.
	if err := os.WriteFile(filepath.Join(leaf, hashes[5]), []byte("x"), 0o644); err != nil {
		t.Fatalf("WriteFile failed: %v", err)
	}

	var seen []string
	if _, err := store.VerifyChunks(context.Background(), "", 0, func(c ChunkCheck) error {
		if c.Hash == first {
			// GC deleting a chunk the walk has already listed must not stop the pass or
			// count as damage.
			if err := store.DeleteChunk(context.Background(), doomed); err != nil {
				return err
			}
		}
		seen = append(seen, c.Hash)
		return nil
	}); err != nil {
		t.Fatalf("VerifyChunks failed: %v", err)
	}
	want := append(slices.Clone(hashes), first)
	slices.Sort(want)
	if !slices.Equal(seen, want) {
		t.Fatalf("checked %v, want every chunk but the deleted one %v", seen, want)
	}
}

func TestVerifyChunkAndVerifyChunksArguments(t *testing.T) {
	store := newTestStore(t)
	ctx := context.Background()
	visit := func(ChunkCheck) error { return nil }

	if _, err := store.VerifyChunk(ctx, sha256Hex([]byte("absent"))); !errors.Is(err, ErrChunkNotFound) {
		t.Fatalf("VerifyChunk on a missing chunk: err = %v, want ErrChunkNotFound", err)
	}
	if _, err := store.VerifyChunk(ctx, "nope"); !errors.Is(err, ErrInvalidHash) {
		t.Fatalf("VerifyChunk with a bad hash: err = %v, want ErrInvalidHash", err)
	}
	if _, err := store.VerifyChunks(ctx, "nope", 0, visit); !errors.Is(err, ErrInvalidHash) {
		t.Fatalf("VerifyChunks with a bad after: err = %v, want ErrInvalidHash", err)
	}
	if _, err := store.VerifyChunks(ctx, "", -1, visit); err == nil {
		t.Fatal("VerifyChunks with a negative speed: want an error")
	}
	if _, err := store.VerifyChunks(ctx, "", 0, nil); err == nil {
		t.Fatal("VerifyChunks with no visit: want an error")
	}

	// An empty store has nothing to check.
	if last, err := store.VerifyChunks(ctx, "", 0, visit); err != nil || last != "" {
		t.Fatalf("VerifyChunks on an empty store: last %q, err %v", last, err)
	}
}

func TestVerifyChunksFailsWhenAFolderIsGone(t *testing.T) {
	// A volume that goes away mid-pass takes the folders not yet walked with it. That must
	// not end as a finished pass, whichever folder the walk finds missing: the next top
	// folder, the next folder inside the current top folder, or the one being walked.
	for shared, folder := range map[int]func(chunkPath string) string{
		0: func(p string) string { return filepath.Dir(filepath.Dir(p)) },
		2: filepath.Dir,
		4: filepath.Dir,
	} {
		store := newTestStore(t)
		first, second := putSiblingChunks(t, store, shared)
		if shared < 4 && first[:shared+2] == second[:shared+2] {
			t.Fatalf("test chunks %s and %s share more than %d characters", first, second, shared)
		}
		gone := folder(store.chunkPath(second))
		last, err := store.VerifyChunks(context.Background(), "", 0, func(ChunkCheck) error {
			return os.RemoveAll(gone)
		})
		if !errors.Is(err, os.ErrNotExist) || last != first {
			t.Errorf("%d shared characters: last %s, err %v; want a not-exist error after %s", shared, last, err, first)
		}
	}

	store := newTestStore(t)
	if err := os.RemoveAll(store.chunksDir); err != nil {
		t.Fatalf("RemoveAll failed: %v", err)
	}
	if _, err := store.VerifyChunks(context.Background(), "", 0, func(ChunkCheck) error { return nil }); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("pass with no chunks folder: err = %v, want a not-exist error", err)
	}
}

func TestReadFailureTellsDiskErrorsFromAStarvedProcess(t *testing.T) {
	hash := sha256Hex([]byte("chunk"))
	open := func(errno syscall.Errno) error {
		return &os.PathError{Op: "open", Path: hash, Err: errno}
	}

	for _, errno := range []syscall.Errno{syscall.EIO, syscall.EACCES} {
		check, err := readFailure(ChunkCheck{Hash: hash, Bytes: 7}, open(errno))
		if err != nil || check.Hash != hash || check.Bytes != 7 || check.Damage != ChunkUnreadable || !errors.Is(check.Err, errno) {
			t.Errorf("%v: check %+v, err %v; want the chunk reported unreadable", errno, check, err)
		}
	}
	for _, errno := range []syscall.Errno{syscall.EMFILE, syscall.ENFILE, syscall.ENOMEM} {
		check, err := readFailure(ChunkCheck{Hash: hash}, open(errno))
		if !errors.Is(err, errno) || check != (ChunkCheck{}) {
			t.Errorf("%v: check %+v, err %v; want an error and no finding", errno, check, err)
		}
	}
}
