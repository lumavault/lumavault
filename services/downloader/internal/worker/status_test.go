package worker

import (
	"context"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/vpn"
)

// heldConverter signals entered when a conversion starts and holds it until release closes.
type heldConverter struct {
	copyConverter
	entered chan struct{}
	release chan struct{}
}

func (h heldConverter) Convert(ctx context.Context, src, dst, hlsDir, language string) (convert.HLS, error) {
	h.entered <- struct{}{}
	select {
	case <-h.release:
	case <-ctx.Done():
		return convert.HLS{}, context.Cause(ctx)
	}
	return h.copyConverter.Convert(ctx, src, dst, hlsDir, language)
}

// lastStatus returns the downloader status the latest progress report carried.
func (a *fakeAPI) lastStatus() *cinemav1.DownloaderStatus {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.statuses) == 0 {
		return nil
	}
	return a.statuses[len(a.statuses)-1]
}

// With every slot full and claim polling stopped, the status still reaches the API on progress
// reports, and a new VPN exit goes out at once rather than on the next lease renewal.
func TestStatusRidesOnClaimsAndReports(t *testing.T) {
	path, _ := localFile(t, 1000)
	api := newFakeAPI(task("job-1", "link"))
	tunnel := &fakeTunnel{}
	tunnel.exit.Store(&vpn.Exit{Country: "Netherlands", City: "Amsterdam", IP: "185.1.2.3"})
	conv := heldConverter{entered: make(chan struct{}, 1), release: make(chan struct{})}
	h := start(t, api, localFetcher{path}, 1, options{converter: conv, tunnel: tunnel, progressInterval: time.Hour})

	select {
	case <-conv.entered:
	case <-time.After(waitTimeout):
		t.Fatal("conversion never started")
	}
	api.mu.Lock()
	claimed := api.claimStatus
	api.mu.Unlock()
	if claimed.GetSlotCount() != 1 || claimed.GetPublicIp() != "185.1.2.3" || claimed.GetVpnServer() != "Amsterdam" || claimed.GetDiskTotalBytes() == 0 {
		t.Errorf("claim status = %v, want one slot, the VPN exit, and the disk size", claimed)
	}
	waitFor(t, "a report with the slot in use", func() bool {
		s := api.lastStatus()
		return s.GetSlotsInUse() == 1 && s.GetVpnCountry() == "Netherlands"
	})

	tunnel.exit.Store(&vpn.Exit{Country: "Germany", City: "Frankfurt", IP: "185.9.9.9"})
	waitFor(t, "a report with the new VPN exit", func() bool {
		return api.lastStatus().GetPublicIp() == "185.9.9.9"
	})

	close(conv.release)
	h.waitDone(t, 1)
	h.shutdown()
}
