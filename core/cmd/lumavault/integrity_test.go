package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lumavault/lumavault/core/internal/chunkstore"
)

// spyVerifier wraps the real chunk store, records every call, and can stop a pass partway.
type spyVerifier struct {
	inner chunkVerifier
	// onVisit runs before each chunk reaches the integrity check. An error from it stops the
	// pass before that chunk counts as checked.
	onVisit func(visited int) error
	// stopAfter, when positive, ends the run once that many chunks are checked, as a
	// shutdown would. startIntegrity sets cancel.
	stopAfter int
	cancel    context.CancelFunc
	// unreadable, when set, names the chunks reported as unreadable whatever is on disk, as
	// when their files belong to another user. A test may change the answer mid-run.
	unreadable func(hash string) bool

	mu      sync.Mutex
	afters  []string
	speeds  []int64
	visited []string
}

func (s *spyVerifier) VerifyChunks(ctx context.Context, after string, bytesPerSecond int64, visit func(chunkstore.ChunkCheck) error) (string, error) {
	s.mu.Lock()
	s.afters = append(s.afters, after)
	s.speeds = append(s.speeds, bytesPerSecond)
	s.mu.Unlock()
	return s.inner.VerifyChunks(ctx, after, bytesPerSecond, func(check chunkstore.ChunkCheck) error {
		s.mu.Lock()
		n := len(s.visited)
		s.mu.Unlock()
		if s.unreadable != nil && s.unreadable(check.Hash) {
			check = chunkstore.ChunkCheck{Hash: check.Hash, Damage: chunkstore.ChunkUnreadable, Err: os.ErrPermission}
		}
		if s.onVisit != nil {
			if err := s.onVisit(n); err != nil {
				return err
			}
		}
		s.mu.Lock()
		s.visited = append(s.visited, check.Hash)
		s.mu.Unlock()
		err := visit(check)
		if n+1 == s.stopAfter {
			s.cancel()
		}
		return err
	})
}

func (s *spyVerifier) calls() (afters []string, speeds []int64, visited []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.afters), slices.Clone(s.speeds), slices.Clone(s.visited)
}

// integrityStore fills a data folder with n small chunks and returns their names in order.
func integrityStore(t *testing.T, n int) (string, *chunkstore.LocalChunkStore, []string) {
	t.Helper()
	dataDir := t.TempDir()
	cs, err := chunkstore.NewLocalChunkStore(filepath.Join(dataDir, chunkStoreSubdir))
	if err != nil {
		t.Fatal(err)
	}
	var hashes []string
	for i := range n {
		b := fmt.Appendf(nil, "integrity chunk %d", i)
		if _, err := cs.PutChunk(context.Background(), sha(b), bytes.NewReader(b)); err != nil {
			t.Fatal(err)
		}
		hashes = append(hashes, sha(b))
	}
	slices.Sort(hashes)
	return dataDir, cs, hashes
}

func integrityStatePath(dataDir string) string {
	return filepath.Join(dataDir, integritySubdir, integrityStateFile)
}

// startIntegrity builds a check as the Gateway would after a restart and runs it in the
// background. The returned stop ends it and waits for it to save.
func startIntegrity(t *testing.T, spy *spyVerifier, dataDir string, passLength time.Duration, tune func(*integrityCheck)) (*integrityCheck, *lockedBuffer, func()) {
	t.Helper()
	logs := &lockedBuffer{}
	check := newIntegrityCheck(slog.New(slog.NewTextHandler(logs, nil)), spy, dataDir, passLength)
	if tune != nil {
		tune(check)
	}
	ctx, cancel := context.WithCancel(context.Background())
	spy.cancel = cancel
	done := make(chan struct{})
	go func() {
		check.run(ctx)
		close(done)
	}()
	stop := sync.OnceFunc(func() {
		cancel()
		<-done
	})
	t.Cleanup(stop)
	return check, logs, stop
}

func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func passFinished(check *integrityCheck) func() bool {
	return func() bool { return check.snapshot().LastFinished != nil }
}

func savedState(t *testing.T, dataDir string) integrityState {
	t.Helper()
	state, err := loadIntegrityState(integrityStatePath(dataDir))
	if err != nil {
		t.Fatalf("saved state: %v", err)
	}
	return state
}

// stopAfterTwoChunks runs a one-hour pass that is shut down once it has checked two chunks,
// and returns what it saved.
func stopAfterTwoChunks(t *testing.T, cs *chunkstore.LocalChunkStore, dataDir string) integrityState {
	t.Helper()
	_, _, stop := startIntegrity(t, &spyVerifier{inner: cs, stopAfter: 2}, dataDir, time.Hour, nil)
	var saved integrityState
	eventually(t, "the stopped pass to be saved", func() bool {
		saved = savedState(t, dataDir)
		return saved.Pass != nil && saved.Pass.ChunksChecked == 2
	})
	stop()
	return saved
}

// A Gateway stopped mid-pass goes on after the last chunk it checked, at the speed the pass
// started with.
func TestIntegrityPassResumesAfterRestart(t *testing.T) {
	dataDir, cs, hashes := integrityStore(t, 5)

	saved := stopAfterTwoChunks(t, cs, dataDir)
	if saved.Pass == nil || saved.Pass.After != hashes[1] || saved.Pass.ChunksChecked != 2 {
		t.Fatalf("saved pass after the stop = %+v, want it at %s with 2 chunks checked", saved.Pass, hashes[1])
	}
	if saved.Pass.BytesPerSecond != integrityFloorBytesPerSecond || saved.Pass.TotalChunks != 5 {
		t.Fatalf("saved pass = %+v, want the floor speed and 5 chunks in total", saved.Pass)
	}

	// A different floor shows the second run keeps the saved speed instead of setting a new one.
	second := &spyVerifier{inner: cs}
	check, logs, _ := startIntegrity(t, second, dataDir, time.Hour, func(c *integrityCheck) { c.floorBytesPerSecond = 7 })
	eventually(t, "the resumed pass to finish", passFinished(check))

	afters, speeds, visited := second.calls()
	if !slices.Equal(afters, []string{hashes[1]}) || !slices.Equal(speeds, []int64{integrityFloorBytesPerSecond}) {
		t.Fatalf("resumed with after=%v speed=%v, want after=%s at the saved speed", afters, speeds, hashes[1])
	}
	if !slices.Equal(visited, hashes[2:]) {
		t.Fatalf("resumed pass checked %v, want only the chunks after the stop %v", visited, hashes[2:])
	}
	state := check.snapshot()
	if state.Pass != nil || state.LastFinished.ChunksChecked != 5 || !state.LastFinished.StartedAt.Equal(saved.Pass.StartedAt) {
		t.Fatalf("finished pass = %+v, want all 5 chunks counted from the first start", state.LastFinished)
	}
	if !state.FirstRunAt.Equal(saved.FirstRunAt) || state.FirstRunAt.IsZero() {
		t.Fatalf("first run time changed across the restart: %v then %v", saved.FirstRunAt, state.FirstRunAt)
	}
	if !strings.Contains(logs.String(), "integrity pass resumed") {
		t.Fatalf("log does not say the pass resumed:\n%s", logs.String())
	}
}

// The place is saved while a pass moves, so a crash does not send it back to its first chunk.
func TestIntegritySavesPlaceMidPass(t *testing.T) {
	dataDir, cs, hashes := integrityStore(t, 4)
	var midPass integrityState
	spy := &spyVerifier{inner: cs, onVisit: func(visited int) error {
		if visited == 2 {
			// A load error leaves midPass empty, which fails the check below.
			midPass, _ = loadIntegrityState(integrityStatePath(dataDir))
		}
		return nil
	}}
	check, _, stop := startIntegrity(t, spy, dataDir, time.Hour, func(c *integrityCheck) { c.saveInterval = 0 })
	eventually(t, "the pass to finish", passFinished(check))
	stop()

	if midPass.Pass == nil || midPass.Pass.After != hashes[1] || midPass.Pass.ChunksChecked != 2 {
		t.Fatalf("state on disk before the third chunk = %+v, want the pass saved at %s", midPass.Pass, hashes[1])
	}
}

// A chunks folder that is a link to another disk is still measured, so the pass gets a
// speed that fits the library.
func TestChunkTotalsFollowsLinkedChunksFolder(t *testing.T) {
	dataDir, _, _ := integrityStore(t, 3)
	chunksDir := filepath.Join(dataDir, chunkStoreSubdir, chunksSubdir)
	elsewhere := filepath.Join(t.TempDir(), "chunks")
	if err := os.Rename(chunksDir, elsewhere); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, chunksDir); err != nil {
		t.Fatal(err)
	}
	chunks, bytes, err := chunkTotals(context.Background(), chunksDir)
	if err != nil || chunks != 3 || bytes != int64(3*len("integrity chunk 0")) {
		t.Fatalf("chunkTotals = %d chunks, %d bytes, %v; want 3 chunks of %d bytes", chunks, bytes, err, len("integrity chunk 0"))
	}
}

// A damaged chunk is saved as a finding and logged once, and a later pass that finds the
// same damage does not log it again.
func TestIntegrityFindingSavedAndLoggedOnce(t *testing.T) {
	dataDir, cs, hashes := integrityStore(t, 4)
	changed, unreadable := hashes[1], hashes[2]
	if err := os.WriteFile(chunkFile(dataDir, changed), []byte("bit rot"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Root can read a file with no permissions, so the unreadable case needs another user.
	wantFindings := 1
	if os.Geteuid() != 0 {
		if err := os.Chmod(chunkFile(dataDir, unreadable), 0); err != nil {
			t.Fatal(err)
		}
		wantFindings = 2
	}

	check, logs, stop := startIntegrity(t, &spyVerifier{inner: cs}, dataDir, time.Hour, nil)
	eventually(t, "the pass to finish", passFinished(check))
	stop()

	saved := savedState(t, dataDir)
	if len(saved.Findings) != wantFindings {
		t.Fatalf("saved findings = %+v, want %d", saved.Findings, wantFindings)
	}
	if got := saved.Findings[changed]; got.Damage != integrityDamageChanged || got.Error != "" || got.FoundAt.IsZero() {
		t.Fatalf("finding for the changed chunk = %+v", got)
	}
	if strings.Count(logs.String(), "found a damaged chunk") != wantFindings || !strings.Contains(logs.String(), "chunk="+changed+" damage=changed") {
		t.Fatalf("log should name each damaged chunk once:\n%s", logs.String())
	}
	if wantFindings == 2 {
		got := saved.Findings[unreadable]
		if got.Damage != integrityDamageUnreadable || got.Error != "permission denied" {
			t.Fatalf("finding for the unreadable chunk = %+v, want the disk error without the file path", got)
		}
	}

	// A pass length this short makes the next pass due at once after the restart.
	again, logs, _ := startIntegrity(t, &spyVerifier{inner: cs}, dataDir, time.Nanosecond, nil)
	eventually(t, "a second pass to finish", func() bool {
		return again.snapshot().LastFinished.FinishedAt.After(saved.LastFinished.FinishedAt)
	})
	if strings.Contains(logs.String(), "found a damaged chunk") {
		t.Fatalf("second pass logged a finding that was already listed:\n%s", logs.String())
	}
	if got := again.snapshot().Findings; len(got) != wantFindings || !got[changed].FoundAt.Equal(saved.Findings[changed].FoundAt) {
		t.Fatalf("findings after the second pass = %+v, want the first ones kept", got)
	}
}

// A state file the Gateway cannot use is logged and replaced by a fresh pass.
func TestIntegrityUnreadableStateStartsFresh(t *testing.T) {
	cases := map[string]string{
		"not json":      `{"version": 1, "pass"`,
		"other version": `{"version": 2, "findings": {}}`,
		"bad place":     `{"version": 1, "pass": {"pass_length": "1h0m0s", "bytes_per_second": 5, "after": "../../etc"}}`,
		"no speed":      `{"version": 1, "pass": {"pass_length": "1h0m0s", "bytes_per_second": 0}}`,
	}
	for name, content := range cases {
		t.Run(name, func(t *testing.T) {
			dataDir, cs, hashes := integrityStore(t, 3)
			if err := os.MkdirAll(filepath.Dir(integrityStatePath(dataDir)), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(integrityStatePath(dataDir), []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}

			spy := &spyVerifier{inner: cs}
			check, logs, stop := startIntegrity(t, spy, dataDir, time.Hour, nil)
			eventually(t, "the fresh pass to finish", passFinished(check))
			stop()

			if !strings.Contains(logs.String(), "state file is unreadable") {
				t.Fatalf("log does not warn about the state file:\n%s", logs.String())
			}
			if afters, _, visited := spy.calls(); !slices.Equal(afters, []string{""}) || !slices.Equal(visited, hashes) {
				t.Fatalf("pass started after %q and checked %v, want every chunk from the first", afters, visited)
			}
			if saved := savedState(t, dataDir); saved.LastFinished == nil || saved.LastFinished.ChunksChecked != 3 {
				t.Fatalf("state file was not replaced by a readable one: %+v", saved)
			}
		})
	}
}

// Changing the pass length while a pass is under way drops it for a fresh pass at a new speed.
func TestIntegrityPassLengthChangeStartsFresh(t *testing.T) {
	dataDir, cs, hashes := integrityStore(t, 4)
	stopAfterTwoChunks(t, cs, dataDir)
	if err := os.WriteFile(chunkFile(dataDir, hashes[0]), []byte("bit rot"), 0o644); err != nil {
		t.Fatal(err)
	}

	second := &spyVerifier{inner: cs}
	check, logs, _ := startIntegrity(t, second, dataDir, 2*time.Hour, nil)
	eventually(t, "the fresh pass to finish", passFinished(check))

	if afters, _, visited := second.calls(); !slices.Equal(afters, []string{""}) || !slices.Equal(visited, hashes) {
		t.Fatalf("pass started after %q and checked %v, want every chunk from the first", afters, visited)
	}
	if !strings.Contains(logs.String(), "integrity pass length changed") {
		t.Fatalf("log does not say why the pass started over:\n%s", logs.String())
	}
	if got := check.snapshot().Findings; len(got) != 1 || got[hashes[0]].Damage != integrityDamageChanged {
		t.Fatalf("findings = %+v, want the chunk damaged behind the dropped pass", got)
	}
}

// A pass that stops on an error keeps its place, waits, and goes on from the same chunk.
func TestIntegrityPassRetriesAfterError(t *testing.T) {
	dataDir, cs, hashes := integrityStore(t, 3)
	failed := false
	spy := &spyVerifier{inner: cs, onVisit: func(visited int) error {
		if visited == 1 && !failed {
			failed = true
			return errors.New("out of file handles")
		}
		return nil
	}}
	check, logs, stop := startIntegrity(t, spy, dataDir, time.Hour, func(c *integrityCheck) { c.retryWait = 10 * time.Millisecond })
	eventually(t, "the pass to finish after its retry", passFinished(check))
	stop()

	afters, _, visited := spy.calls()
	if !slices.Equal(afters, []string{"", hashes[0]}) || !slices.Equal(visited, hashes) {
		t.Fatalf("passes started after %q and checked %v, want a retry after %s that checks each chunk once", afters, visited, hashes[0])
	}
	if !strings.Contains(logs.String(), "integrity pass stopped on an error") || !strings.Contains(logs.String(), "out of file handles") {
		t.Fatalf("log does not show the error stop:\n%s", logs.String())
	}
	if saved := savedState(t, dataDir); saved.LastFinished.ChunksChecked != 3 {
		t.Fatalf("finished pass = %+v, want 3 chunks checked", saved.LastFinished)
	}
}

// A chunks folder that is gone stops the pass before it starts, and it is tried again.
func TestIntegrityPassRetriesWhenChunksFolderIsGone(t *testing.T) {
	dataDir, cs, _ := integrityStore(t, 2)
	chunksDir := filepath.Join(dataDir, chunkStoreSubdir, chunksSubdir)
	if err := os.Rename(chunksDir, chunksDir+".away"); err != nil {
		t.Fatal(err)
	}
	check, logs, _ := startIntegrity(t, &spyVerifier{inner: cs}, dataDir, time.Hour, func(c *integrityCheck) { c.retryWait = 10 * time.Millisecond })
	eventually(t, "the error stop to be logged", func() bool {
		return strings.Contains(logs.String(), "integrity pass stopped on an error")
	})
	if state := check.snapshot(); state.Pass != nil || state.LastFinished != nil {
		t.Fatalf("state = %+v, want no pass while the chunks folder is gone", state)
	}

	if err := os.Rename(chunksDir+".away", chunksDir); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the pass to finish once the folder is back", passFinished(check))
}

// A shard folder that cannot be listed does not keep a pass from starting. The pass checks
// the chunks before that folder, stops there with the error, and keeps its place.
func TestIntegrityPassStopsAtUnlistableShardFolder(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can list a folder with no permissions")
	}
	dataDir, cs, hashes := integrityStore(t, 3)
	if hashes[1][:2] == hashes[2][:2] {
		t.Fatalf("test chunks %s and %s share a shard folder", hashes[1], hashes[2])
	}
	shard := filepath.Join(dataDir, chunkStoreSubdir, chunksSubdir, hashes[2][:2])
	if err := os.Chmod(shard, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(shard, 0o755) })

	check, logs, _ := startIntegrity(t, &spyVerifier{inner: cs}, dataDir, time.Hour, nil)
	eventually(t, "the pass to stop at the folder", func() bool {
		return strings.Contains(logs.String(), "integrity pass stopped on an error")
	})
	pass := check.snapshot().Pass
	if pass == nil || pass.After != hashes[1] || pass.ChunksChecked != 2 || pass.TotalChunks != 2 {
		t.Fatalf("pass = %+v, want it stopped after %s with the 2 chunks it could count and check", pass, hashes[1])
	}
}

// A run of unreadable chunks as long as the limit stops the pass before the run. The chunks
// stay listed, a retry does not log them again, and the pass goes past them once they read.
func TestIntegrityPassStopsAtRunOfUnreadableChunks(t *testing.T) {
	const limit = integrityUnreadableRunLimit
	dataDir, cs, hashes := integrityStore(t, limit+3)
	run := hashes[1 : 1+limit]
	var repaired atomic.Bool
	unreadable := func(hash string) bool { return !repaired.Load() && slices.Contains(run, hash) }
	stops := func(logs *lockedBuffer) int {
		return strings.Count(logs.String(), "integrity pass stopped on an error")
	}

	_, logs, stop := startIntegrity(t, &spyVerifier{inner: cs, unreadable: unreadable}, dataDir, time.Hour, nil)
	eventually(t, "the pass to stop at the run", func() bool { return stops(logs) == 1 })
	stop()

	first, err := os.Stat(chunkFile(dataDir, hashes[0]))
	if err != nil {
		t.Fatal(err)
	}
	saved := savedState(t, dataDir)
	if saved.Pass == nil || saved.Pass.After != hashes[0] || saved.Pass.ChunksChecked != 1 || saved.Pass.BytesChecked != first.Size() {
		t.Fatalf("saved pass = %+v, want it back at %s with only that chunk and its %d bytes counted", saved.Pass, hashes[0], first.Size())
	}
	if len(saved.Findings) != limit {
		t.Fatalf("%d findings saved, want the %d chunks of the run", len(saved.Findings), limit)
	}
	for _, hash := range run {
		if got := saved.Findings[hash]; got.Damage != integrityDamageUnreadable || got.Error != "permission denied" {
			t.Fatalf("finding for %s = %+v, want it unreadable", hash, got)
		}
	}
	if got := strings.Count(logs.String(), "found a damaged chunk"); got != limit {
		t.Fatalf("%d chunks logged as damaged, want %d:\n%s", got, limit, logs.String())
	}
	if want := fmt.Sprintf("%d chunks in a row could not be read", limit); !strings.Contains(logs.String(), want) {
		t.Fatalf("log does not say why the pass stopped:\n%s", logs.String())
	}

	// After a restart the pass meets the same run, on its first try and on a retry.
	second := &spyVerifier{inner: cs, unreadable: unreadable}
	check, logs, _ := startIntegrity(t, second, dataDir, time.Hour, func(c *integrityCheck) { c.retryWait = 10 * time.Millisecond })
	eventually(t, "the pass to stop at the run twice more", func() bool { return stops(logs) >= 2 })
	if strings.Contains(logs.String(), "found a damaged chunk") {
		t.Fatalf("a retry logged chunks that were already listed:\n%s", logs.String())
	}
	if afters, _, _ := second.calls(); slices.ContainsFunc(afters, func(after string) bool { return after != hashes[0] }) {
		t.Fatalf("retries started after %v, want each one after %s", afters, hashes[0])
	}

	repaired.Store(true)
	eventually(t, "the pass to finish once the chunks read again", passFinished(check))
	state := check.snapshot()
	if state.LastFinished.ChunksChecked != int64(limit+3) {
		t.Fatalf("finished pass checked %d chunks, want each of the %d counted once", state.LastFinished.ChunksChecked, limit+3)
	}
	if len(state.Findings) != limit {
		t.Fatalf("%d findings after the chunks read again, want the %d kept", len(state.Findings), limit)
	}
}

// A run one short of the limit does not stop the pass, whether an intact or a changed chunk
// ends it.
func TestIntegrityPassGoesOnAfterShorterRunOfUnreadableChunks(t *testing.T) {
	const short = integrityUnreadableRunLimit - 1
	dataDir, cs, hashes := integrityStore(t, 2*short+2)
	changed, intact := hashes[short], hashes[2*short+1]
	if err := os.WriteFile(chunkFile(dataDir, changed), []byte("bit rot"), 0o644); err != nil {
		t.Fatal(err)
	}
	spy := &spyVerifier{inner: cs, unreadable: func(hash string) bool { return hash != changed && hash != intact }}
	check, logs, stop := startIntegrity(t, spy, dataDir, time.Hour, nil)
	eventually(t, "the pass to finish", passFinished(check))
	stop()

	if strings.Contains(logs.String(), "integrity pass stopped on an error") {
		t.Fatalf("pass stopped on a run shorter than the limit:\n%s", logs.String())
	}
	state := check.snapshot()
	if state.LastFinished.ChunksChecked != int64(2*short+2) || len(state.Findings) != 2*short+1 {
		t.Fatalf("pass checked %d chunks and listed %d findings, want %d and %d",
			state.LastFinished.ChunksChecked, len(state.Findings), 2*short+2, 2*short+1)
	}
	if state.Findings[changed].Damage != integrityDamageChanged {
		t.Fatalf("finding for the changed chunk = %+v", state.Findings[changed])
	}
}

// A pass that ends early waits until one pass length after it started, also across a restart.
func TestIntegrityWaitsOutPassLength(t *testing.T) {
	dataDir, cs, _ := integrityStore(t, 2)
	spy := &spyVerifier{inner: cs}
	check, _, stop := startIntegrity(t, spy, dataDir, time.Hour, nil)
	eventually(t, "the pass to finish", passFinished(check))
	if wait := check.untilNextPass(); wait < 59*time.Minute || wait > time.Hour {
		t.Fatalf("next pass is due in %s, want about one hour", wait)
	}
	time.Sleep(50 * time.Millisecond)
	stop()
	if afters, _, _ := spy.calls(); len(afters) != 1 {
		t.Fatalf("%d passes ran inside one pass length, want 1", len(afters))
	}

	restarted := &spyVerifier{inner: cs}
	_, _, stop = startIntegrity(t, restarted, dataDir, time.Hour, nil)
	time.Sleep(50 * time.Millisecond)
	stop()
	if afters, _, _ := restarted.calls(); len(afters) != 0 {
		t.Fatalf("a restart started %d passes before the next one was due", len(afters))
	}

	// A clock set back since the last pass leaves a start time in the future. The next pass
	// must not wait for the clock to catch up with it.
	check.state.LastFinished.StartedAt = time.Now().Add(48 * time.Hour)
	check.save()
	afterClockChange := &spyVerifier{inner: cs}
	again, _, _ := startIntegrity(t, afterClockChange, dataDir, time.Hour, nil)
	eventually(t, "a pass to run after the clock was set back", func() bool {
		return again.snapshot().LastFinished.StartedAt.Before(time.Now())
	})
	time.Sleep(50 * time.Millisecond)
	if afters, _, _ := afterClockChange.calls(); len(afters) != 1 {
		t.Fatalf("%d passes ran after the clock was set back, want 1", len(afters))
	}
}

func TestPassSpeed(t *testing.T) {
	const floor = integrityFloorBytesPerSecond
	fourteenDays := 14 * 24 * time.Hour
	cases := map[string]struct {
		totalBytes int64
		passLength time.Duration
		want       int64
	}{
		"empty library reads at the floor":   {0, fourteenDays, floor},
		"small library reads at the floor":   {10 << 30, fourteenDays, floor},
		"large library is spread evenly":     {4 << 40, fourteenDays, 3635952},
		"speed rounds up":                    {floor*10 + 1, 10 * time.Second, floor + 1},
		"very short pass does not overflow":  {4 << 40, time.Nanosecond, 4 << 40},
		"a second counts as the least there": {4 << 40, 500 * time.Millisecond, 4 << 40},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if got := passSpeed(tc.totalBytes, tc.passLength, floor); got != tc.want {
				t.Fatalf("passSpeed(%d, %s) = %d, want %d", tc.totalBytes, tc.passLength, got, tc.want)
			}
		})
	}
}

// The running Gateway checks its chunks by default and saves what it finds.
func TestRunIntegrityCheck(t *testing.T) {
	dataDir, _, hashes := integrityStore(t, 2)
	if err := os.WriteFile(chunkFile(dataDir, hashes[0]), []byte("bit rot"), 0o644); err != nil {
		t.Fatal(err)
	}
	startServer(t, "-insecure-no-auth", "-addr", "127.0.0.1:0", "-data-dir", dataDir, "-gc-interval", "0", "-free-space-reserve", "0")
	eventually(t, "the finding to be saved", func() bool {
		state, err := loadIntegrityState(integrityStatePath(dataDir))
		return err == nil && state.LastFinished != nil && state.Findings[hashes[0]].Damage == integrityDamageChanged
	})
}

// A pass length of zero turns the check off: nothing is read and no state is written.
func TestRunIntegrityCheckOff(t *testing.T) {
	dataDir, _, _ := integrityStore(t, 2)
	t.Setenv(envIntegrityPassLength, "0")
	base := startServer(t, "-insecure-no-auth", "-addr", "127.0.0.1:0", "-data-dir", dataDir, "-gc-interval", "0", "-free-space-reserve", "0")
	res, err := http.Get(base + "/healthz")
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("healthz: %v %v", res, err)
	}
	res.Body.Close()
	// Long enough for the check in TestRunIntegrityCheck to have saved its first pass.
	time.Sleep(100 * time.Millisecond)
	if _, err := os.Stat(filepath.Join(dataDir, integritySubdir)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("integrity folder exists with the check off (stat error %v)", err)
	}
}
