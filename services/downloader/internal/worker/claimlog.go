package worker

import (
	"errors"
	"log/slog"
	"time"

	"connectrpc.com/connect/v2"
)

// errTunnelDown marks a claim skipped because the tunnel check failed.
var errTunnelDown = errors.New("not claiming")

// claimProblem logs claim failures once when they start, again at a slow interval while they
// last, and once when they end, so an outage does not log a line on every poll. A failure of a
// different kind ends the current problem and starts a new one.
type claimProblem struct {
	log    *slog.Logger
	remind time.Duration
	now    func() time.Time

	kind     string
	since    time.Time
	lastLine time.Time
}

func newClaimProblem(log *slog.Logger, remind time.Duration) *claimProblem {
	return &claimProblem{log: log, remind: remind, now: time.Now}
}

// failed records a claim that failed with err.
func (p *claimProblem) failed(err error) {
	now := p.now()
	kind := claimFailureKind(err)
	if p.kind != "" && p.kind != kind {
		p.log.Info("claim failure ended", "kind", p.kind, "for", p.lasted(now))
		p.kind = ""
	}
	if p.kind == "" {
		p.kind, p.since, p.lastLine = kind, now, now
		p.log.Warn("claim failed", "kind", kind, "err", err)
		return
	}
	if now.Sub(p.lastLine) >= p.remind {
		p.lastLine = now
		p.log.Warn("claim still failing", "kind", kind, "for", p.lasted(now), "err", err)
	}
}

// ok records a claim that reached the API without error.
func (p *claimProblem) ok() {
	if p.kind == "" {
		return
	}
	p.log.Info("claims working again", "kind", p.kind, "for", p.lasted(p.now()))
	p.kind = ""
}

func (p *claimProblem) lasted(now time.Time) time.Duration {
	return now.Sub(p.since).Round(time.Second)
}

// claimFailureKind is tunnel for a down tunnel, or api_ plus the Connect code, such as
// api_unavailable or api_unauthenticated.
func claimFailureKind(err error) string {
	if errors.Is(err, errTunnelDown) {
		return "tunnel"
	}
	return "api_" + connect.CodeOf(err).String()
}
