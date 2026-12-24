package worker

import (
	"sync"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// lease is a running job's lease token, expiry, step, and progress, shared by the job and the
// goroutine that reports progress and renews its lease. It is the job's fetch.Reporter.
type lease struct {
	mu         sync.Mutex
	tok        string
	expires    time.Time
	step       cinemav1.DownloadStep
	downloaded uint64
	total      uint64
	// choice is the torrent file choice waiting to go out on the next progress report.
	choice *cinemav1.TorrentFileChoice
	// relayed is set for Play now jobs the relay serves, which prepare playback before serving.
	// serving is set once the current candidate's file is served.
	relayed bool
	serving bool
	// live is set while the candidate's fetch runs and reports stats: from its start, or from
	// the moment a race picks it. meter and swarm measure it meanwhile; swarm is nil for HTTPS.
	live  bool
	meter meter
	swarm func() *cinemav1.TorrentSwarm
	// conversion is set while a conversion step reports progress on a source of known length.
	conversion *conversion
	// saving is set at the Saving step once the files to save are known.
	saving *saving
	// file is the copy queue's file that the bytes of saving count toward too, nil for none.
	file *fileSave
	// copying is set once the job's copies are being made, also while their encode waits.
	copying *copying
	// tickets are the upload tickets for the job's quality copies under this lease.
	tickets map[cinemav1.CopyKind]copyTicket
}

type copyTicket struct {
	value     string
	grantedAt time.Time
}

// copying is how far the quality copies are that a job makes together.
type copying struct {
	// kinds are the copies no report named yet, then the last one, which later reports go on under.
	// Each kind is named once, so the API logs that it started.
	kinds []cinemav1.CopyKind
	stats convert.CopyStats
}

// saving is how far the Saving step's current pass is through the job's files, and its meter.
type saving struct {
	phase       cinemav1.SavingPhase
	done, total uint64
	meter       meter
}

// conversion is how far the current conversion step is through its work, counted in source
// time, and its speed meter.
type conversion struct {
	done, length time.Duration
	meter        meter
}

func newLease(task *cinemav1.DownloadTask) *lease {
	l := &lease{}
	l.reset(task)
	return l
}

// reset moves to a new candidate, which carries its own lease and starts from zero.
func (l *lease) reset(task *cinemav1.DownloadTask) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.tok = task.GetLeaseToken()
	l.expires = task.GetLeaseExpiresAt().AsTime()
	l.step = cinemav1.DownloadStep_DOWNLOAD_STEP_CONNECTING
	l.downloaded = 0
	l.total = task.GetSizeBytes()
	l.choice = nil
	l.serving = false
	// A raced candidate's stats start once it wins.
	l.live = len(task.GetRace()) == 0
	l.meter = meter{}
	l.swarm = nil
	l.conversion = nil
	l.saving = nil
	l.file = nil
	l.copying = nil
	l.tickets = nil
}

// startLive starts stats for a race winner, which fetched before the lease saw it.
func (l *lease) startLive(firstByte time.Time, swarm func() *cinemav1.TorrentSwarm) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.live = true
	l.meter.firstByte = firstByte
	l.swarm = swarm
}

// fetchEnded stops stats once the candidate's fetch returns.
func (l *lease) fetchEnded() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.live = false
	l.swarm = nil
}

// Swarm keeps the torrent's swarm reader for the stats.
func (l *lease) Swarm(read func() *cinemav1.TorrentSwarm) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.swarm = read
}

// waitingForDisk shows a job that has not reached its source yet as waiting for disk while
// its fetch waits for scratch space, and as connecting again once it has the space.
func (l *lease) waitingForDisk(on bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	switch {
	case on && l.step == cinemav1.DownloadStep_DOWNLOAD_STEP_CONNECTING:
		l.step = cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_DISK
	case !on && l.step == cinemav1.DownloadStep_DOWNLOAD_STEP_WAITING_FOR_DISK:
		l.step = cinemav1.DownloadStep_DOWNLOAD_STEP_CONNECTING
	}
}

func (l *lease) token() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.tok
}

func (l *lease) expiresAt() time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.expires
}

func (l *lease) renewed(expires time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.expires = expires
}

// Progress records bytes fetched so far. A total of 0 keeps the size the source reported. The
// first byte moves a connecting job to downloading.
func (l *lease) Progress(downloaded, total uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.downloaded = downloaded
	if total > 0 {
		l.total = total
	}
	if downloaded > 0 && l.meter.firstByte.IsZero() {
		l.meter.firstByte = time.Now()
	}
	if downloaded > 0 && l.step == cinemav1.DownloadStep_DOWNLOAD_STEP_CONNECTING {
		l.step = cinemav1.DownloadStep_DOWNLOAD_STEP_DOWNLOADING
	}
	if l.relayed && !l.serving && l.step == cinemav1.DownloadStep_DOWNLOAD_STEP_DOWNLOADING && readyToPrepare(l.downloaded, l.total) {
		l.step = cinemav1.DownloadStep_DOWNLOAD_STEP_PREPARING_PLAYBACK
	}
}

// readyToPrepare is the one rule for when a Play now job starts getting ready to play: once
// it holds as many bytes as the relay needs at the start of the file. For a torrent this only
// approximates the start being on disk, since pieces arrive out of order.
func readyToPrepare(downloaded, total uint64) bool {
	need := uint64(constants.RelayServableBytes)
	if total > 0 {
		need = min(need, total)
	}
	return downloaded >= need
}

// servingStarted marks the candidate's file as served, which ends getting ready to play.
func (l *lease) servingStarted() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.serving = true
	if l.step == cinemav1.DownloadStep_DOWNLOAD_STEP_PREPARING_PLAYBACK {
		l.step = cinemav1.DownloadStep_DOWNLOAD_STEP_DOWNLOADING
	}
}

// converted records how far the current conversion step is through work of length. A zero length
// ends it, and so does one too short to count in microseconds, so the next step starts from zero
// with its own speed. It is the job's convert.ProgressFunc.
func (l *lease) converted(done, length time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if length.Microseconds() <= 0 {
		l.conversion = nil
		return
	}
	if l.conversion == nil {
		l.conversion = &conversion{}
	}
	l.conversion.done, l.conversion.length = done, length
}

// savingPhase starts a pass of the Saving step over files of total bytes, from zero.
func (l *lease) savingPhase(phase cinemav1.SavingPhase, total uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.setFile(nil)
	l.saving = &saving{phase: phase, total: total}
}

// savingFile starts f's part of the current saving pass, unless it is on already. The file before it
// waits again.
func (l *lease) savingFile(f *fileSave) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.setFile(f)
}

// setFile is savingFile for callers that hold mu.
func (l *lease) setFile(f *fileSave) {
	if f == l.file {
		return
	}
	if l.file != nil {
		l.file.wait()
	}
	if f != nil {
		f.start(l.saving.phase)
	}
	l.file = f
}

// fileStored ends the current file's part of the pass, once all of it is stored.
func (l *lease) fileStored() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file != nil {
		l.file.finish()
		l.file = nil
	}
}

// saved adds bytes hashed or stored to the current saving pass. It is the progress function of
// upload.PlanFile and upload.WithProgress.
func (l *lease) saved(bytes int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.saving != nil && bytes > 0 {
		l.saving.done += uint64(bytes)
		if l.file != nil {
			l.file.add(bytes)
		}
	}
}

// copied records how far the job's copies of these kinds are.
func (l *lease) copied(kinds []cinemav1.CopyKind, stats convert.CopyStats) {
	l.mu.Lock()
	defer l.mu.Unlock()
	// The last kind stays once the others were named, so it tells one ffmpeg run from the next.
	if l.copying == nil || l.copying.kinds[len(l.copying.kinds)-1] != kinds[len(kinds)-1] {
		l.copying = &copying{kinds: kinds}
	}
	l.copying.stats = stats
}

// copiesMade ends the copies' progress, before the job saves its files.
func (l *lease) copiesMade() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.copying = nil
}

// copySent moves on to the next kind once a report named this one.
func (l *lease) copySent(sent *cinemav1.CopyProgress) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if c := l.copying; sent != nil && c != nil && len(c.kinds) > 1 && c.kinds[0] == sent.GetKind() {
		c.kinds = c.kinds[1:]
	}
}

// copyTicket is the ticket kept for a quality copy, or empty when there is none that lasts.
func (l *lease) copyTicket(kind cinemav1.CopyKind) string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if t := l.tickets[kind]; time.Since(t.grantedAt) < constants.CopyTicketMaxAge {
		return t.value
	}
	return ""
}

func (l *lease) keepCopyTicket(kind cinemav1.CopyKind, ticket string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.tickets == nil {
		l.tickets = map[cinemav1.CopyKind]copyTicket{}
	}
	l.tickets[kind] = copyTicket{value: ticket, grantedAt: time.Now()}
}

// savedBytes is how far the current saving pass is, 0 before one starts.
func (l *lease) savedBytes() uint64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.saving == nil {
		return 0
	}
	return l.saving.done
}

// pauseFile shows the current file as waiting until rewindSaved, while its upload waits for storage.
func (l *lease) pauseFile() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file != nil {
		l.file.pause()
	}
}

// rewindSaved sets the current saving pass back to done and goes on with a paused file, so a file
// sent again after a wait for storage is not counted twice.
func (l *lease) rewindSaved(done uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.saving != nil {
		if l.file != nil {
			l.file.add(int64(done) - int64(l.saving.done))
			l.file.resume()
		}
		l.saving.done = done
	}
}

// FileChosen queues the torrent file choice for the next progress report.
func (l *lease) FileChosen(choice *cinemav1.TorrentFileChoice) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.choice = choice
}

func (l *lease) progress() (downloaded, total uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.downloaded, l.total
}

func (l *lease) setStep(step cinemav1.DownloadStep) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.step = step
}

func (l *lease) currentStep() cinemav1.DownloadStep {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.step
}

// leaseState is what a progress report carries, read in one go.
type leaseState struct {
	token      string
	step       cinemav1.DownloadStep
	downloaded uint64
	total      uint64
	choice     *cinemav1.TorrentFileChoice
	// stats is nil while the candidate's fetch is not live.
	stats *cinemav1.DownloadJobStats
	// conversion is nil unless a conversion step reports progress.
	conversion *cinemav1.ConversionProgress
	// saving is nil unless the job saves its files.
	saving *cinemav1.SavingProgress
	// copying is nil unless the job's copies are being made.
	copying *cinemav1.CopyProgress
}

// state reads the lease at a moment and, while the fetch is live, the conversion reports, or
// the job saves, samples its speed then. Call it once per check, since each call adds a sample.
func (l *lease) state(at time.Time) leaseState {
	l.mu.Lock()
	s := leaseState{token: l.tok, step: l.step, downloaded: l.downloaded, total: l.total, choice: l.choice}
	if c := l.conversion; c != nil {
		c.meter.add(at, uint64(c.done.Microseconds()))
		s.conversion = conversionProgress(&c.meter, c.done, c.length)
	}
	if sv := l.saving; sv != nil {
		sv.meter.add(at, sv.done)
		s.saving = savingProgress(&sv.meter, sv.phase, sv.done, sv.total)
	}
	if c := l.copying; c != nil {
		s.copying = copyProgress(c.kinds[0], c.stats)
	}
	if !l.live {
		l.mu.Unlock()
		return s
	}
	l.meter.add(at, l.downloaded)
	s.stats = jobStats(&l.meter, at, s.downloaded, s.total)
	read := l.swarm
	l.mu.Unlock()
	// The swarm reader takes the torrent client's locks, so it runs outside the lease's.
	if read != nil {
		s.stats.Swarm = read()
	}
	return s
}

// choiceSent drops the queued file choice once a report carried it, unless a newer one
// replaced it meanwhile.
func (l *lease) choiceSent(choice *cinemav1.TorrentFileChoice) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.choice == choice {
		l.choice = nil
	}
}
