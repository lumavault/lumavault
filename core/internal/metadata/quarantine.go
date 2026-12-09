package metadata

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	lumavaultv1 "github.com/lumavault/lumavault/core/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/core/internal/validate"
	"google.golang.org/protobuf/proto"
)

// DamagedManifest describes a manifest file that failed its load checks and was moved
// out of the objects folder into the quarantine folder.
type DamagedManifest struct {
	// File is the manifest's original path under the objects folder.
	File string
	// MovedTo is the manifest's path in the quarantine folder.
	MovedTo string
	// Reason says which check the file failed.
	Reason error
}

// DamagedAtLoad returns the manifests this store moved to quarantine when it opened.
func (s *LocalMetadataStore) DamagedAtLoad() []DamagedManifest {
	return append([]DamagedManifest(nil), s.damagedAtLoad...)
}

// QuarantineDir returns the folder that holds damaged manifests set aside at startup.
func (s *LocalMetadataStore) QuarantineDir() string {
	return s.quarantineDir
}

// QuarantinedManifests lists the file names currently in the quarantine folder, including
// ones set aside by earlier runs. The folder is read on every call, so an admin who repairs
// or deletes a file is seen without a restart.
func (s *LocalMetadataStore) QuarantinedManifests() ([]string, error) {
	entries, err := os.ReadDir(s.quarantineDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("metadata: read quarantine dir: %w", err)
	}
	var names []string
	for _, entry := range entries {
		if !entry.IsDir() {
			names = append(names, entry.Name())
		}
	}
	return names, nil
}

// loadFromDisk reads every <id>.pb manifest in objectsDir and restores the in-memory Engine.
// A manifest that does not parse or fails checkManifest is moved to the quarantine folder
// instead of stopping startup; a file that cannot be read at all still fails, since that
// points at the disk rather than one damaged file.
func (s *LocalMetadataStore) loadFromDisk() error {
	entries, err := os.ReadDir(s.objectsDir)
	if err != nil {
		return fmt.Errorf("metadata: read objects dir: %w", err)
	}

	var objects []*lumavaultv1.ObjectMetadata
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".pb") {
			continue
		}
		path := filepath.Join(s.objectsDir, entry.Name())
		raw, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("metadata: read object file %s: %w", entry.Name(), err)
		}
		obj := &lumavaultv1.ObjectMetadata{}
		reason := proto.Unmarshal(raw, obj)
		if reason == nil {
			reason = checkManifest(obj, strings.TrimSuffix(entry.Name(), ".pb"))
		}
		if reason != nil {
			if err := s.quarantine(path, reason); err != nil {
				return err
			}
			continue
		}
		objects = append(objects, obj)
	}

	return s.engine.Restore(objects)
}

// quarantine moves a damaged manifest out of objectsDir so later startups load cleanly,
// keeping the file so an admin can repair it.
func (s *LocalMetadataStore) quarantine(path string, reason error) error {
	dest := filepath.Join(s.quarantineDir, filepath.Base(path))
	if _, err := os.Lstat(dest); err == nil {
		// An earlier copy of the same name is kept rather than overwritten.
		dest = fmt.Sprintf("%s.%d", dest, time.Now().UnixNano())
	}
	if err := os.Rename(path, dest); err != nil {
		return fmt.Errorf("metadata: quarantine object file %s: %w", filepath.Base(path), err)
	}
	if err := s.syncDir(s.quarantineDir); err != nil {
		return fmt.Errorf("metadata: sync quarantine dir: %w", err)
	}
	if err := s.syncDir(s.objectsDir); err != nil {
		return fmt.Errorf("metadata: sync objects dir: %w", err)
	}
	s.damagedAtLoad = append(s.damagedAtLoad, DamagedManifest{File: path, MovedTo: dest, Reason: reason})
	return nil
}

// checkManifest applies the commit rules to a loaded manifest, so a file cut off partway
// through its chunk list is caught here rather than by GC or a stream. It also requires the
// embedded ID to match the file name.
func checkManifest(obj *lumavaultv1.ObjectMetadata, fileID string) error {
	if obj.Id != fileID || validate.ObjectID(obj.Id) != nil {
		return fmt.Errorf("%w: file name and embedded object id %q do not match", ErrInvalidArgument, obj.Id)
	}
	return invalidArg(validate.CommitRequest(&lumavaultv1.CommitObjectRequest{
		Namespace:          obj.Namespace,
		Filename:           obj.Filename,
		MimeType:           obj.MimeType,
		SizeBytes:          obj.SizeBytes,
		ChunkSizeBytes:     obj.ChunkSizeBytes,
		Sha256Digest:       obj.Sha256Digest,
		ChunkHashes:        obj.ChunkHashes,
		ThumbnailChunkHash: obj.ThumbnailChunkHash,
	}))
}
