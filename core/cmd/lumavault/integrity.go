package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"math"
	"path/filepath"
	"sync"
	"time"

	"github.com/lumavault/lumavault/core/internal/chunkstore"
	"github.com/lumavault/lumavault/core/internal/validate"
)

// chunkVerifier is the part of the local chunk store the integrity check reads through.
type chunkVerifier interface {
	VerifyChunks(ctx context.Context, after string, bytesPerSecond int64, visit func(chunkstore.ChunkCheck) error) (string, error)
}

// integrityCheck keeps one pass over every stored chunk going in the background. It only
// reports: a damaged chunk is logged and saved as a finding, and nothing is moved or deleted.
type integrityCheck struct {
	log    *slog.Logger
	chunks chunkVerifier
	// chunksDir is walked for file sizes when a pass starts, to set its speed.
	chunksDir  string
	statePath  string
	passLength time.Duration
	// The fields below are the constants of the same names, kept here so tests can shorten them.
	floorBytesPerSecond int64
	saveInterval        time.Duration
	retryWait           time.Duration

	mu    sync.Mutex
	state integrityState
}

// newIntegrityCheck loads the saved state from the data folder. A state file that cannot be
// read is logged and replaced by a fresh pass, so it never stops the Gateway.
func newIntegrityCheck(log *slog.Logger, chunks chunkVerifier, dataDir string, passLength time.Duration) *integrityCheck {
	c := &integrityCheck{
		log:                 log,
		chunks:              chunks,
		chunksDir:           filepath.Join(dataDir, chunkStoreSubdir, chunksSubdir),
		statePath:           filepath.Join(dataDir, integritySubdir, integrityStateFile),
		passLength:          passLength,
		floorBytesPerSecond: integrityFloorBytesPerSecond,
		saveInterval:        integritySaveInterval,
		retryWait:           integrityRetryWait,
	}
	state, err := loadIntegrityState(c.statePath)
	if err != nil {
		log.Warn("integrity check state file is unreadable, so a fresh pass starts and earlier findings are forgotten until they are found again",
			"file", c.statePath, "err", err)
		state = newIntegrityState()
	}
	c.state = state
	return c
}

// snapshot returns a copy of the pass under way, the last finished pass and the findings.
// It is how anything outside the goroutine in run reads the state, which is why the state
// sits behind a lock.
func (c *integrityCheck) snapshot() integrityState {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.state.clone()
}

// run keeps passes going until ctx ends. A pass that stops on an error keeps its place and
// goes on after retryWait. A pass that ends early waits until one pass length after it
// started, so there is one pass per pass length however small the library is.
func (c *integrityCheck) run(ctx context.Context) {
	for {
		wait := c.untilNextPass()
		if wait <= 0 {
			err := c.runPass(ctx)
			if ctx.Err() != nil {
				return
			}
			if err == nil {
				continue
			}
			c.log.Warn("integrity pass stopped on an error; it keeps its place and tries again later", "err", err, "retry_in", c.retryWait.String())
			wait = c.retryWait
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

// untilNextPass is how long to wait before the next pass. It is zero or less when a pass is
// under way, none has finished yet, or the next one is due.
func (c *integrityCheck) untilNextPass() time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.state.Pass != nil || c.state.LastFinished == nil {
		return 0
	}
	started := c.state.LastFinished.StartedAt
	// A start time still ahead means the clock was set back since, so the wait cannot be
	// worked out from it. A pass now costs little and gives the next one a start time to trust.
	if started.After(time.Now()) {
		return 0
	}
	return time.Until(started.Add(c.passLength))
}

// runPass starts or resumes a pass and runs it to its end. Any error, including ctx ending,
// leaves the pass saved at the last chunk checked. A run of unreadable chunks as long as
// integrityUnreadableRunLimit is such an error, and leaves the pass saved before the run, so
// the retry checks those chunks again and goes on once they can be read.
func (c *integrityCheck) runPass(ctx context.Context) error {
	after, bytesPerSecond, err := c.resumeOrStartPass(ctx)
	if err != nil {
		return err
	}
	lastSave := time.Now()
	// unreadableRun counts the unreadable chunks since the last one that could be read, and
	// beforeRun is the pass as it was before the first of them.
	unreadableRun := 0
	var beforeRun integrityPass
	_, err = c.chunks.VerifyChunks(ctx, after, bytesPerSecond, func(check chunkstore.ChunkCheck) error {
		if check.Damage != chunkstore.ChunkUnreadable {
			unreadableRun = 0
		} else {
			if unreadableRun == 0 {
				c.mu.Lock()
				beforeRun = *c.state.Pass
				c.mu.Unlock()
			}
			unreadableRun++
		}
		c.record(check)
		if unreadableRun >= integrityUnreadableRunLimit {
			c.backTo(beforeRun)
			return fmt.Errorf("%d chunks in a row could not be read (%s), which points at the disk or the files' owner rather than at the chunks; they stay listed as findings and the pass goes back to before them",
				unreadableRun, diskErrorText(check.Err))
		}
		if time.Since(lastSave) >= c.saveInterval {
			c.save()
			lastSave = time.Now()
		}
		return nil
	})
	if err != nil {
		c.save()
		return err
	}
	c.finishPass()
	return nil
}

// resumeOrStartPass returns where the pass goes on from and how fast it reads. It starts a
// fresh pass when none is saved, or when the saved one was paced for another pass length.
func (c *integrityCheck) resumeOrStartPass(ctx context.Context) (after string, bytesPerSecond int64, err error) {
	c.mu.Lock()
	var saved integrityPass
	if c.state.Pass != nil {
		saved = *c.state.Pass
	}
	c.mu.Unlock()
	if saved.PassLength == c.passLength.String() {
		c.log.Info("integrity pass resumed", "after_chunk", saved.After, "chunks_checked", saved.ChunksChecked, "bytes_per_second", saved.BytesPerSecond)
		return saved.After, saved.BytesPerSecond, nil
	}
	if saved.PassLength != "" {
		c.log.Info("integrity pass length changed, so the pass under way is dropped for a fresh one", "was", saved.PassLength, "now", c.passLength.String())
	}

	totalChunks, totalBytes, err := chunkTotals(ctx, c.chunksDir)
	if err != nil {
		return "", 0, fmt.Errorf("measure the chunk store: %w", err)
	}
	pass := &integrityPass{
		StartedAt:      time.Now(),
		PassLength:     c.passLength.String(),
		BytesPerSecond: passSpeed(totalBytes, c.passLength, c.floorBytesPerSecond),
		TotalChunks:    totalChunks,
		TotalBytes:     totalBytes,
	}
	c.mu.Lock()
	c.state.Pass = pass
	if c.state.FirstRunAt.IsZero() {
		c.state.FirstRunAt = pass.StartedAt
	}
	c.mu.Unlock()
	c.save()
	c.log.Info("integrity pass started", "chunks", totalChunks, "bytes", totalBytes, "bytes_per_second", pass.BytesPerSecond, "pass_length", pass.PassLength)
	return "", pass.BytesPerSecond, nil
}

// record moves the pass past one checked chunk, and lists and logs a finding when the chunk
// failed. A chunk already listed with the same damage is not logged again.
func (c *integrityCheck) record(check chunkstore.ChunkCheck) {
	finding := integrityFinding{FoundAt: time.Now()}
	switch check.Damage {
	case chunkstore.ChunkChanged:
		finding.Damage = integrityDamageChanged
	case chunkstore.ChunkUnreadable:
		finding.Damage = integrityDamageUnreadable
		finding.Error = diskErrorText(check.Err)
	}

	c.mu.Lock()
	c.state.Pass.After = check.Hash
	c.state.Pass.ChunksChecked++
	c.state.Pass.BytesChecked += check.Bytes
	isNew := finding.Damage != "" && c.state.Findings[check.Hash].Damage != finding.Damage
	if isNew {
		c.state.Findings[check.Hash] = finding
	}
	c.mu.Unlock()

	if isNew {
		c.log.Error("integrity check found a damaged chunk", "chunk", check.Hash, "damage", finding.Damage, "err", finding.Error)
	}
}

// backTo puts the pass back at an earlier place, so the chunks checked since are checked and
// counted again. Findings listed since stay listed.
func (c *integrityCheck) backTo(earlier integrityPass) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.state.Pass.After = earlier.After
	c.state.Pass.ChunksChecked = earlier.ChunksChecked
	c.state.Pass.BytesChecked = earlier.BytesChecked
}

// finishPass files the pass under way as the last finished one.
func (c *integrityCheck) finishPass() {
	c.mu.Lock()
	pass := c.state.Pass
	finished := &integrityFinishedPass{
		StartedAt:     pass.StartedAt,
		FinishedAt:    time.Now(),
		ChunksChecked: pass.ChunksChecked,
		BytesChecked:  pass.BytesChecked,
	}
	c.state.LastFinished = finished
	c.state.Pass = nil
	findings := len(c.state.Findings)
	c.mu.Unlock()
	c.save()
	c.log.Info("integrity pass finished", "chunks_checked", finished.ChunksChecked, "bytes_checked", finished.BytesChecked,
		"findings", findings, "next_pass_at", finished.StartedAt.Add(c.passLength))
}

// save writes the state file. A failed save is logged and the pass goes on from memory, so
// the next save can still succeed. Only the goroutine in run calls it.
func (c *integrityCheck) save() {
	c.mu.Lock()
	data, err := json.MarshalIndent(c.state, "", "  ")
	c.mu.Unlock()
	if err == nil {
		err = writeFileAtomic(c.statePath, data)
	}
	if err != nil {
		c.log.Warn("could not save the integrity check's place and findings; a restart before the next save checks some chunks again", "file", c.statePath, "err", err)
	}
}

// chunkTotals counts the stored chunks and their bytes from file sizes, without reading
// them. A chunk GC removes mid-walk is skipped. A chunks folder that is gone or cannot be
// listed is an error, as it is for the pass itself.
func chunkTotals(ctx context.Context, chunksDir string) (chunks, bytes int64, err error) {
	// WalkDir does not follow a link at its root, and would count nothing in a chunks folder
	// that is a link to another disk.
	chunksDir, err = filepath.EvalSymlinks(chunksDir)
	if err != nil {
		return 0, 0, err
	}
	err = filepath.WalkDir(chunksDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			// A shard folder that cannot be listed only makes the totals a little low. Failing
			// here would keep the pass from checking the chunks before that folder, where the
			// pass itself stops with the error and keeps its place.
			if path != chunksDir {
				return nil
			}
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if d.IsDir() || validate.Hash(d.Name()) != nil {
			return nil
		}
		info, err := d.Info()
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		chunks++
		bytes += info.Size()
		return nil
	})
	return chunks, bytes, err
}

// passSpeed is the read speed that gets through totalBytes in one pass length, and never
// below the floor.
func passSpeed(totalBytes int64, passLength time.Duration, floor int64) int64 {
	// Counting a shorter pass length as one second keeps the speed within the total bytes.
	seconds := max(passLength.Seconds(), 1)
	return max(floor, int64(math.Ceil(float64(totalBytes)/seconds)))
}

// diskErrorText is the cause of a disk error without the file path, which would give away
// where the data folder sits to whoever reads the findings.
func diskErrorText(err error) string {
	if err == nil {
		return ""
	}
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		return pathErr.Err.Error()
	}
	return err.Error()
}
