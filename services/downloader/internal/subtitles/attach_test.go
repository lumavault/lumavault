package subtitles

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	iamv1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/iam/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/iam/v1/iamv1connect"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/v1/lumavaultv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/api"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fakegateway"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
)

const (
	apiKey = "lvk_abc_secret"
	ticket = "upload-ticket"
)

// fakeLibrary serves the IAM upload RPCs and AddSubtitleTrack.
type fakeLibrary struct {
	iamv1connect.UnimplementedIamServiceHandler
	cinemav1connect.UnimplementedCinemaServiceHandler

	mu        sync.Mutex
	prepared  []*iamv1.PrepareUploadRequest
	cancelled []string
	added     []*cinemav1.AddSubtitleTrackRequest
	refuse    bool
}

func (f *fakeLibrary) PrepareUpload(ctx context.Context, req *iamv1.PrepareUploadRequest) (*iamv1.PrepareUploadResponse, error) {
	if info, ok := connect.CallInfoForServerContext(ctx); !ok || info.RequestHeader().Get(constants.APIKeyHeader) != apiKey {
		return nil, connect.NewError(connect.CodeUnauthenticated, "invalid API key")
	}
	if req.GetManifestHash() == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, "manifest_hash is required")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.prepared = append(f.prepared, req)
	return &iamv1.PrepareUploadResponse{ReservationId: "res-1", UploadTicket: ticket}, nil
}

func (f *fakeLibrary) CancelUpload(_ context.Context, req *iamv1.CancelUploadRequest) (*iamv1.CancelUploadResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cancelled = append(f.cancelled, req.GetReservationId())
	return &iamv1.CancelUploadResponse{}, nil
}

func (f *fakeLibrary) AddSubtitleTrack(_ context.Context, req *cinemav1.AddSubtitleTrackRequest) (*cinemav1.AddSubtitleTrackResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.refuse {
		return nil, connect.NewError(connect.CodeInvalidArgument, "language is not valid")
	}
	f.added = append(f.added, req)
	return &cinemav1.AddSubtitleTrackResponse{Track: &cinemav1.SubtitleTrack{Id: "track-1"}}, nil
}

func setup(t *testing.T, lib *fakeLibrary) (*Attacher, *fakegateway.Gateway) {
	t.Helper()
	server := connect.NewServer()
	iamv1connect.RegisterIamServiceHandler(server, lib)
	cinemav1connect.RegisterCinemaServiceHandler(server, lib)
	mux := http.NewServeMux()
	connecthttp.Mount(mux, server)
	apiSrv := httptest.NewServer(http.StripPrefix(constants.RPCPrefix, mux))
	t.Cleanup(apiSrv.Close)
	gw := fakegateway.New(ticket)
	t.Cleanup(gw.Server.Close)
	storage := lumavaultv1connect.NewStorageServiceClient(connect.NewClient(
		connecthttp.NewTransport(gw.Server.Client(), gw.Server.URL)))
	a := New(api.NewIAM(apiSrv.Client(), apiSrv.URL, apiKey), api.NewCinema(apiSrv.Client(), apiSrv.URL, apiKey),
		upload.New(storage, gw.Server.Client(), gw.Server.URL))
	return a, gw
}

func vtt(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "0.en.vtt")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAttachStoresTheTrackAsWebVTT(t *testing.T) {
	lib := &fakeLibrary{}
	a, gw := setup(t, lib)
	body := "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n"
	sub := convert.Subtitle{Path: vtt(t, body), Language: "en", Label: "SDH", Default: true}
	if err := a.Attach(context.Background(), "file-1", sub); err != nil {
		t.Fatal(err)
	}
	if len(lib.prepared) != 1 || !lib.prepared[0].GetSharedLibrary() || lib.prepared[0].GetApp() != iamv1.App_APP_CINEMA ||
		lib.prepared[0].GetSizeBytes() != uint64(len(body)) {
		t.Errorf("prepared %v, want one shared-library Cinema upload of the file's size", lib.prepared)
	}
	if len(lib.added) != 1 {
		t.Fatalf("added %d tracks, want 1", len(lib.added))
	}
	got := lib.added[0]
	if got.GetMediaFileId() != "file-1" || got.GetReservationId() != "res-1" || got.GetLanguage() != "en" ||
		got.GetLabel() != "SDH" || !got.GetIsDefault() || got.GetIsForced() || !got.GetFromDownload() {
		t.Errorf("AddSubtitleTrack got %v", got)
	}
	obj, stored, ok := gw.Object(got.GetObjectId())
	if !ok || string(stored) != body || obj.GetMimeType() != constants.VTTMimeType || obj.GetFilename() != "0.en.vtt" {
		t.Errorf("stored %q as %s (%s), want the track as text/vtt", stored, obj.GetFilename(), obj.GetMimeType())
	}
	committed := upload.Plan{
		SizeBytes: int64(obj.GetSizeBytes()), ChunkSizeBytes: int64(obj.GetChunkSizeBytes()), ChunkHashes: obj.GetChunkHashes(),
	}.ManifestHash()
	if lib.prepared[0].GetManifestHash() != committed {
		t.Errorf("ticket request carried manifest %s, want the committed one %s", lib.prepared[0].GetManifestHash(), committed)
	}
	if len(lib.cancelled) != 0 {
		t.Errorf("cancelled %v after a good attach", lib.cancelled)
	}
}

func TestAttachCancelsTheReservationWhenRefused(t *testing.T) {
	lib := &fakeLibrary{refuse: true}
	a, _ := setup(t, lib)
	if err := a.Attach(context.Background(), "file-1", convert.Subtitle{Path: vtt(t, "WEBVTT\n")}); err == nil {
		t.Fatal("attach succeeded, want the refusal")
	}
	if len(lib.cancelled) != 1 || lib.cancelled[0] != "res-1" {
		t.Errorf("cancelled %v, want the reservation", lib.cancelled)
	}
}

func TestAttachRefusesAnEmptyTrack(t *testing.T) {
	lib := &fakeLibrary{}
	a, _ := setup(t, lib)
	if err := a.Attach(context.Background(), "file-1", convert.Subtitle{Path: vtt(t, "")}); err == nil {
		t.Fatal("attach succeeded for an empty file")
	}
	if len(lib.prepared) != 0 {
		t.Errorf("reserved %d uploads for an empty file", len(lib.prepared))
	}
}
