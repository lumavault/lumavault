package fetch

import (
	"context"
	"io"
	"path/filepath"

	"github.com/anacrolix/torrent"
	"github.com/lumavault/lumavault/services/downloader/internal/bittorrent"
)

// torrentMedia is a Play now or Wait for quality job's torrent file as the relay serves it.
type torrentMedia struct {
	t       *bittorrent.Torrent
	f       *torrent.File
	release func()
}

func (m *torrentMedia) Name() string { return filepath.Base(m.f.DisplayPath()) }
func (m *torrentMedia) Size() int64  { return m.f.Length() }

// NewReader returns a responsive reader: it hands back bytes as soon as they arrive, and the
// client fetches the pieces under and just ahead of it before any other.
func (m *torrentMedia) NewReader(ctx context.Context) io.ReadSeekCloser {
	r := m.f.NewReader()
	r.SetResponsive()
	r.SetContext(ctx)
	return r
}

func (m *torrentMedia) Completed() int64 { return m.f.BytesCompleted() }

func (m *torrentMedia) Ready(off, n int64) bool {
	if n <= 0 {
		return true
	}
	pieceLen := m.t.Info().PieceLength
	start := m.f.Offset() + off
	for i := start / pieceLen; i <= (start+n-1)/pieceLen; i++ {
		if !m.t.PieceState(int(i)).Complete {
			return false
		}
	}
	return true
}

// SetBackground raises or drops the file's own priority. Pieces a reader waits on keep their
// reader priority either way, so pausing leaves the player's part as the only fetch.
func (m *torrentMedia) SetBackground(on bool) {
	if on {
		m.f.SetPriority(torrent.PiecePriorityNormal)
	} else {
		m.f.SetPriority(torrent.PiecePriorityNone)
	}
}

func (m *torrentMedia) Starved() bool {
	return m.t.Stats().ActivePeers == 0 && !bittorrent.Complete(m.f)
}

// Close drops this job's use of the torrent, which deletes its files once no other job uses
// it, and frees the source's disk space.
func (m *torrentMedia) Close() error {
	defer m.release()
	return m.t.Drop()
}
