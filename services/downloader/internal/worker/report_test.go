package worker

import (
	"context"
	"io"
	"log/slog"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
)

// reportClient records when each progress report arrives and what it carried.
type reportClient struct {
	cinemav1connect.CinemaSourcesServiceClient
	mu      sync.Mutex
	start   time.Time
	reports []timedReport
}

type timedReport struct {
	at  time.Duration
	req *cinemav1.ReportDownloadProgressRequest
}

func (c *reportClient) ReportDownloadProgress(_ context.Context, req *cinemav1.ReportDownloadProgressRequest) (*cinemav1.ReportDownloadProgressResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.reports = append(c.reports, timedReport{time.Since(c.start), req})
	return &cinemav1.ReportDownloadProgressResponse{LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute))}, nil
}

// take returns the reports since the last call.
func (c *reportClient) take() []timedReport {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.reports
	c.reports = nil
	return out
}

// stallRelay is a Relay whose stall flag the test sets.
type stallRelay struct {
	Relay
	stalled atomic.Bool
}

func (r *stallRelay) Stalled(string) bool { return r.stalled.Load() }

func TestProgressReportsFollowChangesWithHeartbeatsWhileIdle(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client := &reportClient{start: time.Now()}
		relay := &stallRelay{}
		w := New(client, nil, nil, copyConverter{}, nil, &fakeTunnel{}, Config{ProgressInterval: 15 * time.Second, Relay: relay}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		// A raced job has no live stats before it has a winner, so only changes and heartbeats report.
		l := newLease(&cinemav1.DownloadTask{JobId: "job-1", LeaseToken: "lease", LeaseExpiresAt: timestamppb.New(time.Now().Add(time.Minute)), Race: []*cinemav1.RaceCandidate{{}}})
		ctx, cancel := context.WithCancelCause(t.Context())
		defer cancel(nil)
		go w.keepLease(ctx, cancel, "job-1", l, w.log)

		// Idle: the first check reports the connecting step, then only 15-second heartbeats.
		time.Sleep(50*time.Second + time.Millisecond)
		synctest.Wait()
		assertTimes(t, "idle", client.take(), 1*time.Second, 16*time.Second, 31*time.Second, 46*time.Second)

		// Bytes every 100ms for 5 seconds: one report a second, no more.
		for i := range 50 {
			l.Progress(uint64(i+1)*1000, 0)
			time.Sleep(100 * time.Millisecond)
		}
		synctest.Wait()
		got := client.take()
		if len(got) != 5 {
			t.Errorf("reported %d times in 5 seconds of bytes, want 5", len(got))
		}
		for i := 1; i < len(got); i++ {
			if gap := got[i].at - got[i-1].at; gap < time.Second {
				t.Errorf("reports %s apart while bytes arrived, want at least a second", gap)
			}
		}
		if len(got) > 0 && got[0].req.GetStep() != cinemav1.DownloadStep_DOWNLOAD_STEP_DOWNLOADING {
			t.Errorf("step = %s once bytes arrived, want downloading", got[0].req.GetStep())
		}

		// A step change and a stall change each reach the API within a second.
		time.Sleep(2500 * time.Millisecond)
		synctest.Wait()
		client.take()
		changed := time.Since(client.start)
		l.setStep(cinemav1.DownloadStep_DOWNLOAD_STEP_CONVERTING)
		time.Sleep(time.Second)
		synctest.Wait()
		got = client.take()
		if len(got) != 1 || got[0].req.GetStep() != cinemav1.DownloadStep_DOWNLOAD_STEP_CONVERTING || got[0].at-changed > time.Second {
			t.Errorf("after a step change got %v, want one converting report within a second", got)
		}
		changed = time.Since(client.start)
		relay.stalled.Store(true)
		time.Sleep(time.Second)
		synctest.Wait()
		got = client.take()
		if len(got) != 1 || !got[0].req.GetStalled() || got[0].at-changed > time.Second {
			t.Errorf("after a stall got %v, want one stalled report within a second", got)
		}
	})
}

func assertTimes(t *testing.T, phase string, got []timedReport, want ...time.Duration) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: reported %d times, want %d", phase, len(got), len(want))
	}
	for i := range got {
		if got[i].at.Round(time.Millisecond) != want[i] {
			t.Errorf("%s: report %d at %s, want %s", phase, i, got[i].at, want[i])
		}
	}
}
