package worker

import (
	"math"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/vpn"
)

// statusChange is the part of the downloader's status whose change sends a progress report at
// once. Disk bytes and the oldest conversion wait move every second, so they ride along only.
type statusChange struct {
	exit               vpn.Exit
	slotsInUse         int
	conversionsRunning int
	conversionsWaiting int
}

// conversions counts the conversions running and waiting, and each title waiting for its copies as
// one more waiting. The oldest wait leaves copies out, since they wait for hours as a rule.
func (w *Worker) conversions() convert.Queue {
	q := w.converter.Queue()
	q.Waiting += w.copies.waiting()
	return q
}

func (w *Worker) statusChange() statusChange {
	q := w.conversions()
	return statusChange{exit: w.tunnel.Exit(), slotsInUse: w.slotsInUse(), conversionsRunning: q.Running, conversionsWaiting: q.Waiting}
}

func (w *Worker) slotsInUse() int {
	w.runningMu.Lock()
	defer w.runningMu.Unlock()
	return len(w.running)
}

// status reads the downloader's status for a claim or progress report. The VPN exit is the
// last check's, and a disk that cannot be read leaves its fields at zero.
func (w *Worker) status() *cinemav1.DownloaderStatus {
	exit := w.tunnel.Exit()
	q := w.conversions()
	s := &cinemav1.DownloaderStatus{
		VpnCountry: exit.Country, VpnServer: exit.City, PublicIp: exit.IP,
		SlotsInUse: uint32(w.slotsInUse()), SlotCount: uint32(w.cfg.Jobs),
		ConversionsRunning: uint32(q.Running), ConversionsWaiting: uint32(q.Waiting),
		OldestConversionWaitSeconds: uint32(min(q.OldestWait.Seconds(), math.MaxUint32)),
	}
	if d, err := w.disk.Status(); err == nil {
		s.DiskTotalBytes, s.DiskFreeBytes, s.DiskUnwrittenBytes, s.DiskFloorBytes = d.Total, d.Free, d.Unwritten, d.Floor
	} else {
		w.log.Debug("could not read the scratch disk for the status", "err", err)
	}
	return s
}
