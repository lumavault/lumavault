package fetch

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/anacrolix/torrent"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Torrent fetches the chosen file of a BitTorrent candidate through the shared client.
type Torrent struct {
	Client *bittorrent.Client
	// StallTimeout and PollInterval override the constants when set, for tests.
	StallTimeout time.Duration
	PollInterval time.Duration
}

// Fetch gets the torrent's metadata, reserves space for the chosen file, then downloads only
// that file into dir. The torrent is dropped before Fetch returns, so nothing is shared after.
func (f Torrent) Fetch(ctx context.Context, task *cinemav1.DownloadTask, dir string, space Space, progress Progress) (string, error) {
	loc := task.GetLocation().GetTorrent()
	stall := orDefault(f.StallTimeout, constants.TorrentStallTimeout)
	t, err := f.Client.Add(ctx, loc.GetInfoHash(), loc.GetTrackers(), dir)
	if err != nil {
		return "", err
	}
	defer t.Drop()

	select {
	case <-t.GotInfo():
	case <-ctx.Done():
		return "", context.Cause(ctx)
	case <-time.After(stall):
		return "", fmt.Errorf("%w: no metadata from peers in %s", errStalled, stall)
	}
	file, err := t.ChooseFile(loc.FileIndex)
	if err != nil {
		return "", err
	}
	if file.Length() <= 0 {
		return "", errors.New("chosen torrent file is empty")
	}
	// Pieces at the file's edges are also written into its neighbors, so reserve room for them.
	extra := min(constants.TorrentBoundaryPieces*t.Info().PieceLength, t.Length()-file.Length())
	if err := space.Reserve(ctx, uint64(file.Length()+extra)); err != nil {
		return "", err
	}
	file.Download()
	if err := f.wait(ctx, file, stall, progress); err != nil {
		return "", err
	}
	return t.Path(file), nil
}

// wait polls the file until every piece is in, and fails when no new bytes arrive for stall.
func (f Torrent) wait(ctx context.Context, file *torrent.File, stall time.Duration, progress Progress) error {
	ticker := time.NewTicker(orDefault(f.PollInterval, constants.TorrentPollInterval))
	defer ticker.Stop()
	total := uint64(file.Length())
	last, lastChange := int64(-1), time.Now()
	for {
		done := file.BytesCompleted()
		if done != last {
			last, lastChange = done, time.Now()
			progress(uint64(done), total)
		}
		if bittorrent.Complete(file) {
			return nil
		}
		if time.Since(lastChange) > stall {
			return fmt.Errorf("%w: no new bytes from peers in %s", errStalled, stall)
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
}

// orDefault returns override when set, else fallback.
func orDefault(override, fallback time.Duration) time.Duration {
	if override > 0 {
		return override
	}
	return fallback
}
