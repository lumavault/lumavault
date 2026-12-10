package worker

import (
	"context"

	"github.com/lumavault/lumavault/services/downloader/internal/fetch"
)

// waitSpace tells onWait when a fetch starts and stops waiting for temp disk space, so time
// spent behind a full cap is not mistaken for a slow or stuck source.
type waitSpace struct {
	fetch.Space
	onWait func(waiting bool)
}

func (s waitSpace) Reserve(ctx context.Context, sourceBytes uint64) error {
	s.onWait(true)
	defer s.onWait(false)
	return s.Space.Reserve(ctx, sourceBytes)
}
