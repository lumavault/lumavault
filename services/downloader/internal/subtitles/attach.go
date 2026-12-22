// Package subtitles attaches WebVTT tracks to a finished job's media file, the same way the
// Cinema ingest tool does: reserve a shared-library upload, store the file on the Gateway, then
// AddSubtitleTrack. It mirrors addSubtitle in apps/cinema/ingest/src/library.ts.
package subtitles

import (
	"context"
	"errors"
	"fmt"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	iamv1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/iam/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/iam/v1/iamv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/upload"
)

// Uploader stores a planned local file on the Gateway with an upload ticket bound to the plan's
// manifest, and returns its object ID.
type Uploader interface {
	Upload(ctx context.Context, path string, plan upload.Plan, ticket string) (string, error)
}

// Attacher adds subtitle tracks to media files in the shared library.
type Attacher struct {
	iam      iamv1connect.IamServiceClient
	cinema   cinemav1connect.CinemaServiceClient
	uploader Uploader
}

// New returns an Attacher.
func New(iam iamv1connect.IamServiceClient, cinema cinemav1connect.CinemaServiceClient, uploader Uploader) *Attacher {
	return &Attacher{iam: iam, cinema: cinema, uploader: uploader}
}

// Attach stores one WebVTT track and adds it to the media file. It hashes the file first so the
// ticket is bound to it, and cancels the reservation if any later step fails.
func (a *Attacher) Attach(ctx context.Context, mediaFileID string, sub convert.Subtitle) error {
	plan, err := upload.PlanFile(sub.Path, nil)
	if err != nil {
		return fmt.Errorf("subtitle file: %w", err)
	}
	rpcCtx, cancel := context.WithTimeout(ctx, constants.RPCTimeout)
	prepared, err := a.iam.PrepareUpload(rpcCtx, &iamv1.PrepareUploadRequest{
		App: iamv1.App_APP_CINEMA, SizeBytes: uint64(plan.SizeBytes), SharedLibrary: true,
		ManifestHash: plan.ManifestHash(),
	})
	cancel()
	if err != nil {
		return fmt.Errorf("prepare upload: %w", err)
	}
	if err := a.store(ctx, mediaFileID, sub, plan, prepared); err != nil {
		rpcCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), constants.RPCTimeout)
		defer cancel()
		_, _ = a.iam.CancelUpload(rpcCtx, &iamv1.CancelUploadRequest{ReservationId: prepared.GetReservationId()})
		return err
	}
	return nil
}

func (a *Attacher) store(ctx context.Context, mediaFileID string, sub convert.Subtitle, plan upload.Plan, prepared *iamv1.PrepareUploadResponse) error {
	objectID, err := a.uploader.Upload(ctx, sub.Path, plan, prepared.GetUploadTicket())
	if err != nil {
		return err
	}
	// Once the object exists, finishing beats leaving it unclaimed, so shutdown does not cut
	// this call short.
	rpcCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), constants.RPCTimeout)
	defer cancel()
	res, err := a.cinema.AddSubtitleTrack(rpcCtx, &cinemav1.AddSubtitleTrackRequest{
		MediaFileId:   mediaFileID,
		ReservationId: prepared.GetReservationId(),
		ObjectId:      objectID,
		Language:      sub.Language,
		Label:         sub.Label,
		IsDefault:     sub.Default,
		IsForced:      sub.Forced,
		FromDownload:  true,
	})
	if err != nil {
		return fmt.Errorf("add subtitle track: %w", err)
	}
	if res.GetTrack() == nil {
		return errors.New("AddSubtitleTrack returned no track")
	}
	return nil
}
