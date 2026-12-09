// Package upload stores a local file on the Gateway with an upload ticket, following the
// same chunking rule as the web and Swift SDKs.
package upload

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"connectrpc.com/connect/v2"

	lumavaultv1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrNoSpace marks an upload the Gateway refused because its disk is too full: HTTP 507 for a
// chunk, or resource_exhausted from CommitObject. The same file can be sent again later.
var ErrNoSpace = errors.New("gateway is out of space")

// Uploader sends files to one Gateway.
type Uploader struct {
	storage    lumavaultv1connect.StorageServiceClient
	httpClient *http.Client
	baseURL    string
}

// New returns an Uploader for the Gateway at baseURL. storage must point at the same Gateway.
func New(storage lumavaultv1connect.StorageServiceClient, httpClient *http.Client, baseURL string) *Uploader {
	return &Uploader{storage: storage, httpClient: httpClient, baseURL: strings.TrimSuffix(baseURL, "/")}
}

// Upload sends only the chunks the Gateway lacks and commits the file to the Cinema namespace.
// plan comes from PlanFile, and ticket must be bound to plan.ManifestHash. It returns the new
// object ID. CommitObject is never retried, since a lost reply would leave a duplicate object.
func (u *Uploader) Upload(ctx context.Context, path string, plan Plan, ticket string) (string, error) {
	has, err := u.storage.HasChunks(withTicket(ctx, ticket), &lumavaultv1.HasChunksRequest{ChunkHashes: plan.ChunkHashes})
	if err != nil {
		return "", fmt.Errorf("has chunks: %w", err)
	}
	if err := u.putMissing(ctx, path, ticket, plan, has.GetMissingChunkHashes()); err != nil {
		return "", err
	}

	res, err := u.storage.CommitObject(withTicket(ctx, ticket), &lumavaultv1.CommitObjectRequest{
		Namespace:      lumavaultv1.Namespace_NAMESPACE_CINEMA,
		Filename:       filepath.Base(path),
		MimeType:       mimeTypeFor(path),
		SizeBytes:      uint64(plan.SizeBytes),
		ChunkSizeBytes: uint32(plan.ChunkSizeBytes),
		Sha256Digest:   plan.SHA256Digest,
		ChunkHashes:    plan.ChunkHashes,
		SkipDedup:      true,
	})
	if connect.CodeOf(err) == connect.CodeResourceExhausted {
		return "", fmt.Errorf("commit object: %w: %w", ErrNoSpace, err)
	}
	if err != nil {
		return "", fmt.Errorf("commit object: %w", err)
	}
	if res.GetObject().GetId() == "" {
		return "", errors.New("gateway returned no object for CommitObject")
	}
	return res.GetObject().GetId(), nil
}

// putMissing uploads each missing chunk once, a few at a time, reading each straight from disk.
func (u *Uploader) putMissing(ctx context.Context, path, ticket string, plan Plan, missing []string) error {
	want := make(map[string]bool, len(missing))
	for _, h := range missing {
		want[h] = true
	}
	// A file can repeat a chunk, such as runs of zeros, so send each distinct hash once.
	var indexes []int
	for i, h := range plan.ChunkHashes {
		if want[h] {
			indexes = append(indexes, i)
			delete(want, h)
		}
	}
	if len(indexes) == 0 {
		return nil
	}

	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	next := make(chan int)
	errs := make(chan error, constants.UploadConcurrency)
	var wg sync.WaitGroup
	for range min(constants.UploadConcurrency, len(indexes)) {
		wg.Go(func() {
			for i := range next {
				body := io.NewSectionReader(f, int64(i)*plan.ChunkSizeBytes, plan.ChunkLength(i))
				if err := u.putChunk(ctx, ticket, plan.ChunkHashes[i], body); err != nil {
					errs <- err
					cancel()
					return
				}
			}
		})
	}
send:
	for _, i := range indexes {
		select {
		case next <- i:
		case <-ctx.Done():
			break send
		}
	}
	close(next)
	wg.Wait()
	close(errs)
	if err := <-errs; err != nil {
		return err
	}
	return ctx.Err()
}

// putChunk sends one chunk. The Gateway re-hashes the body and rejects a mismatch.
func (u *Uploader) putChunk(ctx context.Context, ticket, hash string, body *io.SectionReader) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, u.baseURL+"/"+constants.ChunksPath+hash, body)
	if err != nil {
		return err
	}
	req.ContentLength = body.Size()
	req.Header.Set(constants.AuthorizationHeader, constants.BearerPrefix+ticket)
	res, err := u.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("put chunk %s: %w", hash, err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, constants.MaxErrorBodyBytes))
		err := fmt.Errorf("gateway returned %s: %s", res.Status, strings.TrimSpace(string(msg)))
		if res.StatusCode == http.StatusInsufficientStorage {
			err = fmt.Errorf("%w: %w", ErrNoSpace, err)
		}
		return fmt.Errorf("put chunk %s: %w", hash, err)
	}
	var stored struct {
		SizeBytes int64 `json:"size_bytes"`
	}
	if err := json.NewDecoder(res.Body).Decode(&stored); err != nil {
		return fmt.Errorf("put chunk %s: read reply: %w", hash, err)
	}
	if stored.SizeBytes != body.Size() {
		return fmt.Errorf("gateway stored %d bytes for chunk %s, sent %d", stored.SizeBytes, hash, body.Size())
	}
	return nil
}

// withTicket returns a context whose Gateway RPC carries the upload ticket.
func withTicket(ctx context.Context, ticket string) context.Context {
	ctx, info := connect.NewClientContext(ctx)
	info.RequestHeader().Set(constants.AuthorizationHeader, constants.BearerPrefix+ticket)
	return ctx
}

func mimeTypeFor(path string) string {
	// The API takes subtitles only as text/vtt, which the system tables may not list.
	if strings.EqualFold(filepath.Ext(path), constants.VTTExt) {
		return constants.VTTMimeType
	}
	if t := mime.TypeByExtension(filepath.Ext(path)); t != "" {
		return t
	}
	return constants.FallbackMimeType
}
