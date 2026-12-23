package chunkstore

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// ChunkDamage says what re-reading a stored chunk found.
type ChunkDamage int

const (
	// ChunkIntact means the chunk's bytes still hash to its name.
	ChunkIntact ChunkDamage = iota
	// ChunkChanged means the chunk was read in full but its bytes hash to something else.
	ChunkChanged
	// ChunkUnreadable means the disk returned an error before the whole chunk was read.
	ChunkUnreadable
)

// ChunkCheck is the result of re-reading one stored chunk.
type ChunkCheck struct {
	// Hash is the chunk's name, the SHA-256 its bytes should have.
	Hash string
	// Bytes is how many bytes were read, which is less than the file size when Damage is
	// ChunkUnreadable.
	Bytes int64
	// Damage is ChunkIntact unless the chunk failed the check.
	Damage ChunkDamage
	// Err is the disk error behind ChunkUnreadable, and nil otherwise.
	Err error
}

// VerifyChunk re-reads one chunk and compares the SHA-256 of its bytes with its name. It
// returns ErrChunkNotFound when the chunk is not on disk. A disk error is reported in the
// result rather than as an error, since it is a finding about the chunk. Running out of file
// handles or memory is returned as an error, since it says nothing about the chunk.
func (s *LocalChunkStore) VerifyChunk(ctx context.Context, hash string) (ChunkCheck, error) {
	if err := ctx.Err(); err != nil {
		return ChunkCheck{}, err
	}
	if err := checkHash(hash); err != nil {
		return ChunkCheck{}, err
	}
	check := ChunkCheck{Hash: hash}

	// No lock is needed: PutChunk publishes by rename, so an open file is never rewritten,
	// and a chunk GC removes mid-read stays readable until it is closed.
	f, err := os.Open(s.chunkPath(hash))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ChunkCheck{}, ErrChunkNotFound
		}
		return readFailure(check, err)
	}
	defer func() { _ = f.Close() }()

	hasher := sha256.New()
	buf := make([]byte, StreamBufferSize)
	for {
		if err := ctx.Err(); err != nil {
			return ChunkCheck{}, err
		}
		n, readErr := f.Read(buf)
		check.Bytes += int64(n)
		_, _ = hasher.Write(buf[:n])
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return readFailure(check, readErr)
		}
	}
	if hex.EncodeToString(hasher.Sum(nil)) != hash {
		check.Damage = ChunkChanged
	}
	return check, nil
}

// readFailure turns an error from opening or reading a chunk into what VerifyChunk returns.
// The chunk is unreadable unless the process ran out of file handles or memory, which would
// fail any chunk, so the caller gets an error and checks this chunk again later.
func readFailure(check ChunkCheck, err error) (ChunkCheck, error) {
	if errors.Is(err, syscall.EMFILE) || errors.Is(err, syscall.ENFILE) || errors.Is(err, syscall.ENOMEM) {
		return ChunkCheck{}, fmt.Errorf("chunkstore: read chunk %s: %w", check.Hash, err)
	}
	check.Damage, check.Err = ChunkUnreadable, err
	return check, nil
}

// VerifyChunks re-reads every stored chunk whose name sorts after the given one, in name
// order, and passes each result to visit. An empty after starts from the first chunk, so a
// caller resumes a pass by passing the last name it was given. Chunks stored behind the
// walk are not seen until the next pass.
//
// After each chunk it waits long enough that the chunk took at least its size divided by
// bytesPerSecond, so the pass never reads faster than that on average. Zero means no limit.
//
// It returns the name of the last chunk visit accepted, or after if there was none, along
// with the first error from ctx, the disk folders, VerifyChunk, or visit. A chunk that
// disappears mid-pass is skipped, since GC may delete it. A folder that is gone is an error:
// the store never removes one, so the disk under it went away.
func (s *LocalChunkStore) VerifyChunks(ctx context.Context, after string, bytesPerSecond int64, visit func(ChunkCheck) error) (string, error) {
	last := after
	if after != "" {
		if err := checkHash(after); err != nil {
			return last, err
		}
	}
	if bytesPerSecond < 0 {
		return last, errors.New("chunkstore: bytesPerSecond must not be negative")
	}
	if visit == nil {
		return last, errors.New("chunkstore: visit must not be nil")
	}

	// A hash sorts the same as its ab/cd/hash path, so skipping whole shard folders by
	// prefix resumes without listing the chunks already checked.
	prefix := func(n int) string {
		if after == "" {
			return ""
		}
		return after[:n]
	}
	outer, err := sortedNames(s.chunksDir, prefix(2), true)
	if err != nil {
		return last, err
	}
	for _, ab := range outer {
		inner, err := sortedNames(filepath.Join(s.chunksDir, ab), "", true)
		if err != nil {
			return last, err
		}
		for _, cd := range inner {
			if ab+cd < prefix(4) {
				continue
			}
			leaf := filepath.Join(s.chunksDir, ab, cd)
			hashes, err := sortedNames(leaf, "", false)
			if err != nil {
				return last, err
			}
			for _, hash := range hashes {
				// A chunk name filed under the wrong folder is passed over too: checking it
				// would read the file in its right folder, out of name order.
				if hash <= after || !strings.HasPrefix(hash, ab+cd) || checkHash(hash) != nil {
					continue
				}
				started := time.Now()
				check, err := s.VerifyChunk(ctx, hash)
				if errors.Is(err, ErrChunkNotFound) {
					// GC removes the chunk and leaves its folder. With the folder gone too,
					// the disk went away, which no later listing may be left to notice.
					if _, err := os.Stat(leaf); err != nil {
						return last, fmt.Errorf("chunkstore: list %s: %w", cd, err)
					}
					continue
				}
				if err != nil {
					return last, err
				}
				if err := visit(check); err != nil {
					return last, err
				}
				last = hash
				if err := pace(ctx, started, check.Bytes, bytesPerSecond); err != nil {
					return last, err
				}
			}
		}
	}
	return last, nil
}

// sortedNames lists the entries of dir in name order, leaving out names that sort before
// from and, with foldersOnly, anything that is not a folder, so a stray file among the shard
// folders is passed over.
func sortedNames(dir, from string, foldersOnly bool) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("chunkstore: list %s: %w", filepath.Base(dir), err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.Name() >= from && (entry.IsDir() || !foldersOnly) {
			names = append(names, entry.Name())
		}
	}
	return names, nil
}

// pace waits until reading n bytes since started has taken at least n / bytesPerSecond.
func pace(ctx context.Context, started time.Time, n, bytesPerSecond int64) error {
	if bytesPerSecond == 0 {
		return ctx.Err()
	}
	wait := time.Duration(float64(n)/float64(bytesPerSecond)*float64(time.Second)) - time.Since(started)
	if wait <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
