// Package upload stores a local file on the Gateway with an upload ticket, following the
// same chunking rule as the web and Swift SDKs, and reads stored objects back.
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
	"time"

	"connectrpc.com/connect/v2"

	lumavaultv1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// ErrNoSpace marks an upload the Gateway refused because its disk is too full: HTTP 507 for a
// chunk, or resource_exhausted from CommitObject. The same file can be sent again later.
var ErrNoSpace = errors.New("gateway is out of space")

// ErrStalled marks a chunk upload that sent nothing and got no reply for too long, through
// every retry. It points at the network or the Gateway, not at the file.
var ErrStalled = errors.New("chunk upload stalled")

// Uploader sends files to one Gateway, and reads objects from it.
type Uploader struct {
	storage    lumavaultv1connect.StorageServiceClient
	httpClient *http.Client
	baseURL    string
	// A chunk PUT with no bytes sent and no reply for stall is cancelled and sent again after
	// each of retryDelays.
	stall       time.Duration
	retryDelays []time.Duration
	// A read that gets no bytes for readStall is cancelled.
	readStall time.Duration
}

// New returns an Uploader for the Gateway at baseURL. storage must point at the same Gateway.
func New(storage lumavaultv1connect.StorageServiceClient, httpClient *http.Client, baseURL string) *Uploader {
	return &Uploader{
		storage: storage, httpClient: httpClient, baseURL: strings.TrimSuffix(baseURL, "/"),
		stall: constants.ChunkStallTimeout, retryDelays: constants.ChunkRetryDelays,
		readStall: constants.StallTimeout,
	}
}

// progressKey carries the function of a context made by WithProgress.
type progressKey struct{}

// WithProgress returns a context whose uploads tell stored the bytes of each chunk once the
// Gateway has it: at once for chunks it already holds, and as each missing one lands.
func WithProgress(ctx context.Context, stored func(bytes int64)) context.Context {
	return context.WithValue(ctx, progressKey{}, stored)
}

// storedFrom returns the context's progress function, or one that does nothing.
func storedFrom(ctx context.Context) func(bytes int64) {
	if f, _ := ctx.Value(progressKey{}).(func(int64)); f != nil {
		return f
	}
	return func(int64) {}
}

// Upload sends only the chunks the Gateway lacks and commits the file to the Cinema namespace.
// plan comes from PlanFile, and ticket must be bound to plan.ManifestHash. It returns the new
// object ID. CommitObject is never retried, since a lost reply would leave a duplicate object.
func (u *Uploader) Upload(ctx context.Context, path string, plan Plan, ticket string) (string, error) {
	rpcCtx, cancel := withTicket(ctx, ticket)
	has, err := u.storage.HasChunks(rpcCtx, &lumavaultv1.HasChunksRequest{ChunkHashes: plan.ChunkHashes})
	cancel()
	if err != nil {
		return "", fmt.Errorf("has chunks: %w", err)
	}
	if err := u.putMissing(ctx, path, ticket, plan, has.GetMissingChunkHashes()); err != nil {
		return "", err
	}

	rpcCtx, cancel = withTicket(ctx, ticket)
	defer cancel()
	res, err := u.storage.CommitObject(rpcCtx, &lumavaultv1.CommitObjectRequest{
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
	sending := int64(0)
	for i, h := range plan.ChunkHashes {
		if want[h] {
			indexes = append(indexes, i)
			sending += plan.ChunkLength(i)
			delete(want, h)
		}
	}
	stored := storedFrom(ctx)
	stored(plan.SizeBytes - sending)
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
				if err := u.putChunkRetrying(ctx, ticket, plan.ChunkHashes[i], body); err != nil {
					errs <- err
					cancel()
					return
				}
				stored(body.Size())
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

// putChunkRetrying sends one chunk, sending it again after a stall. Chunks are stored by
// hash, so a second copy of a PUT that did land changes nothing.
func (u *Uploader) putChunkRetrying(ctx context.Context, ticket, hash string, body *io.SectionReader) error {
	for attempt := 0; ; attempt++ {
		err := u.putChunk(ctx, ticket, hash, io.NewSectionReader(body, 0, body.Size()))
		if !errors.Is(err, ErrStalled) || attempt == len(u.retryDelays) {
			return err
		}
		timer := time.NewTimer(u.retryDelays[attempt])
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return context.Cause(ctx)
		}
	}
}

// putChunk sends one chunk, cancelling it when no bytes go out and no reply comes back for the
// stall timeout. The Gateway re-hashes the body and rejects a mismatch.
func (u *Uploader) putChunk(ctx context.Context, ticket, hash string, body *io.SectionReader) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	watchdog := time.AfterFunc(u.stall, func() {
		cancel(fmt.Errorf("put chunk %s: %w: nothing sent or received for %s", hash, ErrStalled, u.stall))
	})
	defer watchdog.Stop()

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, u.baseURL+"/"+constants.ChunksPath+hash, &resetOnRead{r: body, timer: watchdog, d: u.stall})
	if err != nil {
		return err
	}
	req.ContentLength = body.Size()
	req.Header.Set(constants.AuthorizationHeader, constants.BearerPrefix+ticket)
	res, err := u.httpClient.Do(req)
	if err != nil {
		if cause := context.Cause(ctx); errors.Is(cause, ErrStalled) {
			return cause
		}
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
		if cause := context.Cause(ctx); errors.Is(cause, ErrStalled) {
			return cause
		}
		return fmt.Errorf("put chunk %s: read reply: %w", hash, err)
	}
	if stored.SizeBytes != body.Size() {
		return fmt.Errorf("gateway stored %d bytes for chunk %s, sent %d", stored.SizeBytes, hash, body.Size())
	}
	return nil
}

// resetOnRead pushes back a stall timer each time the HTTP client reads more of the body.
type resetOnRead struct {
	r     io.Reader
	timer *time.Timer
	d     time.Duration
}

func (b *resetOnRead) Read(p []byte) (int, error) {
	n, err := b.r.Read(p)
	if n > 0 {
		b.timer.Reset(b.d)
	}
	return n, err
}

// withTicket returns a context, bounded by the RPC timeout, whose Gateway RPC carries the
// upload ticket.
func withTicket(ctx context.Context, ticket string) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	ctx, info := connect.NewClientContext(ctx)
	info.RequestHeader().Set(constants.AuthorizationHeader, constants.BearerPrefix+ticket)
	return ctx, cancel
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
