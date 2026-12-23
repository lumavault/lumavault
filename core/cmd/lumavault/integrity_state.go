package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"time"

	"github.com/lumavault/lumavault/core/internal/fsutil"
	"github.com/lumavault/lumavault/core/internal/validate"
)

// The kinds of damage a finding can name.
const (
	integrityDamageChanged    = "changed"
	integrityDamageUnreadable = "unreadable"
)

// integrityState is what the integrity check remembers across restarts, saved as JSON.
type integrityState struct {
	Version int `json:"version"`
	// FirstRunAt is when the check started its first pass on this data folder.
	FirstRunAt time.Time `json:"first_run_at"`
	// Pass is the pass under way, or nil while the check waits for the next one to be due.
	Pass *integrityPass `json:"pass,omitempty"`
	// LastFinished is the latest pass that got through every chunk, or nil before the first.
	LastFinished *integrityFinishedPass `json:"last_finished,omitempty"`
	// Findings holds every chunk that failed a check, keyed by chunk hash.
	Findings map[string]integrityFinding `json:"findings"`
}

// integrityPass is the place and speed of the pass under way.
type integrityPass struct {
	StartedAt time.Time `json:"started_at"`
	// PassLength is the setting the speed was worked out from. A pass saved under another
	// setting is dropped for a fresh one.
	PassLength string `json:"pass_length"`
	// BytesPerSecond is set when the pass starts and kept until it ends.
	BytesPerSecond int64 `json:"bytes_per_second"`
	// TotalChunks and TotalBytes are what the chunk store held when the pass started.
	TotalChunks int64 `json:"total_chunks"`
	TotalBytes  int64 `json:"total_bytes"`
	// After is the last chunk checked, empty before the first.
	After         string `json:"after"`
	ChunksChecked int64  `json:"chunks_checked"`
	BytesChecked  int64  `json:"bytes_checked"`
}

// integrityFinishedPass sums up a pass that got through every chunk.
type integrityFinishedPass struct {
	StartedAt     time.Time `json:"started_at"`
	FinishedAt    time.Time `json:"finished_at"`
	ChunksChecked int64     `json:"chunks_checked"`
	BytesChecked  int64     `json:"bytes_checked"`
}

// integrityFinding is one chunk that failed a check.
type integrityFinding struct {
	// Damage is one of the integrityDamage constants.
	Damage string `json:"damage"`
	// Error is the disk error behind an unreadable chunk, without the file path.
	Error   string    `json:"error,omitempty"`
	FoundAt time.Time `json:"found_at"`
}

func newIntegrityState() integrityState {
	return integrityState{Version: integrityStateVersion, Findings: map[string]integrityFinding{}}
}

// clone returns a copy that shares nothing with s, so a reader can keep it without the lock.
func (s integrityState) clone() integrityState {
	if s.Pass != nil {
		pass := *s.Pass
		s.Pass = &pass
	}
	if s.LastFinished != nil {
		finished := *s.LastFinished
		s.LastFinished = &finished
	}
	s.Findings = maps.Clone(s.Findings)
	return s
}

// loadIntegrityState reads the saved state. A missing file is a first run and gives an empty
// state. Any other failure returns an error, and the caller starts a fresh pass.
func loadIntegrityState(path string) (integrityState, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return newIntegrityState(), nil
	}
	if err != nil {
		return integrityState{}, err
	}
	var state integrityState
	if err := json.Unmarshal(data, &state); err != nil {
		return integrityState{}, err
	}
	if state.Version != integrityStateVersion {
		return integrityState{}, fmt.Errorf("version %d, want %d", state.Version, integrityStateVersion)
	}
	if pass := state.Pass; pass != nil {
		// A pass with either of these wrong would stop on the same error at every retry, or
		// read with no speed limit.
		if pass.BytesPerSecond <= 0 {
			return integrityState{}, fmt.Errorf("pass speed %d is not positive", pass.BytesPerSecond)
		}
		if pass.After != "" {
			if err := validate.Hash(pass.After); err != nil {
				return integrityState{}, err
			}
		}
	}
	if state.Findings == nil {
		state.Findings = map[string]integrityFinding{}
	}
	return state, nil
}

// writeFileAtomic replaces path with data so a crash leaves either the old file or the new
// one, never a partial one. It creates the folder when missing. Callers must not run it
// twice at once for the same path, since both would write the same staging file.
func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := fsutil.MkdirAll(dir, 0o755, fsutil.SyncDir); err != nil {
		return err
	}
	tmpPath := path + ".tmp"
	tmp, err := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	if err = errors.Join(err, tmp.Close()); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return fsutil.SyncDir(dir)
}
