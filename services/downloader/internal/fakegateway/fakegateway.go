// Package fakegateway is an in-memory stand-in for the Storage Gateway, for tests. It checks
// upload tickets and chunk hashes the way the real Gateway does, and keeps everything in memory.
package fakegateway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"

	lumavaultv1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Gateway accepts uploads made with one ticket.
type Gateway struct {
	lumavaultv1connect.UnimplementedStorageServiceHandler

	Server *httptest.Server
	ticket string

	mu      sync.Mutex
	chunks  map[string][]byte
	objects map[string]*lumavaultv1.CommitObjectRequest
	puts    int
	full    bool
}

// New starts a fake Gateway that accepts the given upload ticket. Close it with g.Server.Close.
func New(ticket string) *Gateway {
	g := &Gateway{ticket: ticket, chunks: map[string][]byte{}, objects: map[string]*lumavaultv1.CommitObjectRequest{}}
	server := connect.NewServer()
	lumavaultv1connect.RegisterStorageServiceHandler(server, g)
	mux := http.NewServeMux()
	connecthttp.Mount(mux, server)
	mux.HandleFunc("PUT /"+constants.ChunksPath+"{sha256}", g.putChunk)
	g.Server = httptest.NewServer(mux)
	return g
}

// Seed stores a chunk as if an earlier upload had sent it.
func (g *Gateway) Seed(data []byte) {
	sum := sha256.Sum256(data)
	g.mu.Lock()
	defer g.mu.Unlock()
	g.chunks[hex.EncodeToString(sum[:])] = data
}

// SetFull makes the Gateway refuse chunks with HTTP 507 and commits with resource_exhausted, as
// the real one does below its free-space reserve.
func (g *Gateway) SetFull(full bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.full = full
}

// Puts is how many chunk uploads the Gateway accepted.
func (g *Gateway) Puts() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.puts
}

// Object returns a committed object's manifest and its bytes, reassembled from its chunks.
func (g *Gateway) Object(id string) (*lumavaultv1.CommitObjectRequest, []byte, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	obj, ok := g.objects[id]
	if !ok {
		return nil, nil, false
	}
	var buf bytes.Buffer
	for _, h := range obj.GetChunkHashes() {
		buf.Write(g.chunks[h])
	}
	return obj, buf.Bytes(), true
}

// HasChunks reports the chunks the Gateway does not have.
func (g *Gateway) HasChunks(ctx context.Context, req *lumavaultv1.HasChunksRequest) (*lumavaultv1.HasChunksResponse, error) {
	if err := g.checkRPCTicket(ctx); err != nil {
		return nil, err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	var missing []string
	for _, h := range req.GetChunkHashes() {
		if _, ok := g.chunks[h]; !ok {
			missing = append(missing, h)
		}
	}
	return &lumavaultv1.HasChunksResponse{MissingChunkHashes: missing}, nil
}

// CommitObject checks every chunk and the whole-file digest, then stores the manifest.
func (g *Gateway) CommitObject(ctx context.Context, req *lumavaultv1.CommitObjectRequest) (*lumavaultv1.CommitObjectResponse, error) {
	if err := g.checkRPCTicket(ctx); err != nil {
		return nil, err
	}
	if req.GetNamespace() != lumavaultv1.Namespace_NAMESPACE_CINEMA || !req.GetSkipDedup() {
		return nil, connect.NewError(connect.CodePermissionDenied, "upload ticket allows only Cinema commits with skip_dedup")
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.full {
		return nil, connect.NewError(connect.CodeResourceExhausted, "not enough free disk space")
	}
	whole := sha256.New()
	for _, h := range req.GetChunkHashes() {
		data, ok := g.chunks[h]
		if !ok {
			return nil, connect.NewError(connect.CodeFailedPrecondition, "missing chunk "+h)
		}
		whole.Write(data)
	}
	if hex.EncodeToString(whole.Sum(nil)) != req.GetSha256Digest() {
		return nil, connect.NewError(connect.CodeInvalidArgument, "sha256_digest does not match the chunks")
	}
	id := fmt.Sprintf("obj-%d", len(g.objects)+1)
	g.objects[id] = req
	return &lumavaultv1.CommitObjectResponse{Object: &lumavaultv1.ObjectMetadata{Id: id}}, nil
}

func (g *Gateway) putChunk(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get(constants.AuthorizationHeader) != constants.BearerPrefix+g.ticket {
		http.Error(w, "bad ticket", http.StatusUnauthorized)
		return
	}
	data, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	sum := sha256.Sum256(data)
	hash := r.PathValue("sha256")
	if hex.EncodeToString(sum[:]) != hash {
		http.Error(w, "body does not match its hash", http.StatusBadRequest)
		return
	}
	g.mu.Lock()
	if g.full {
		g.mu.Unlock()
		http.Error(w, "not enough free disk space", http.StatusInsufficientStorage)
		return
	}
	g.chunks[hash] = data
	g.puts++
	g.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(map[string]int{"size_bytes": len(data)})
}

func (g *Gateway) checkRPCTicket(ctx context.Context) error {
	info, ok := connect.CallInfoForServerContext(ctx)
	if !ok || info.RequestHeader().Get(constants.AuthorizationHeader) != constants.BearerPrefix+g.ticket {
		return connect.NewError(connect.CodeUnauthenticated, "bad ticket")
	}
	return nil
}
