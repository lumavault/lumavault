package worker

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"connectrpc.com/connect/v2"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
	"github.com/lumavault/lumavault/services/downloader/internal/fakegateway"
)

// stereoState is the fake API's stereo work.
type stereoState struct {
	// files holds the IDs of the tracks that wait, one list per file, newest file first. A track's
	// object is its ID.
	files  [][]string
	claims int
	// added names each fallback's object by its track, and skipped the tracks given up, in order.
	added   map[string]string
	skipped []string
	// claimErrs, prepareErrs and addErrs fail the next calls of their kind in turn.
	claimErrs, prepareErrs, addErrs []error
}

// next takes the next error off errs.
func next(errs *[]error) error {
	if len(*errs) == 0 {
		return nil
	}
	err := (*errs)[0]
	*errs = (*errs)[1:]
	return err
}

// done takes a track off the waiting ones, or fails when it is not one.
func (s *stereoState) done(track string) error {
	for i, file := range s.files {
		if j := slices.Index(file, track); j >= 0 {
			s.files[i] = slices.Delete(file, j, j+1)
			return nil
		}
	}
	return connect.NewError(connect.CodeFailedPrecondition, "the track does not wait")
}

func (a *fakeAPI) ClaimStereoFallback(ctx context.Context, _ *cinemav1.ClaimStereoFallbackRequest) (*cinemav1.ClaimStereoFallbackResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.stereo.claims++
	if err := next(&a.stereo.claimErrs); err != nil {
		return nil, err
	}
	res := &cinemav1.ClaimStereoFallbackResponse{}
	for _, file := range a.stereo.files {
		for _, id := range file {
			res.Tracks = append(res.Tracks, &cinemav1.StereoFallbackTrack{AudioTrackId: id, ObjectId: id, ReadTicket: fakegateway.ReadTicket(id)})
		}
		if len(file) > 0 {
			break
		}
	}
	return res, nil
}

func (a *fakeAPI) PrepareStereoFallbackUpload(ctx context.Context, req *cinemav1.PrepareStereoFallbackUploadRequest) (*cinemav1.PrepareStereoFallbackUploadResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if req.GetSizeBytes() == 0 || req.GetManifestHash() == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, "size_bytes and manifest_hash are required")
	}
	if err := next(&a.stereo.prepareErrs); err != nil {
		return nil, err
	}
	return &cinemav1.PrepareStereoFallbackUploadResponse{UploadTicket: uploadTicket}, nil
}

func (a *fakeAPI) AddStereoFallback(ctx context.Context, req *cinemav1.AddStereoFallbackRequest) (*cinemav1.AddStereoFallbackResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := next(&a.stereo.addErrs); err != nil {
		return nil, err
	}
	if err := a.stereo.done(req.GetAudioTrackId()); err != nil {
		return nil, err
	}
	a.stereo.added[req.GetAudioTrackId()] = req.GetObjectId()
	return &cinemav1.AddStereoFallbackResponse{}, nil
}

func (a *fakeAPI) SkipStereoFallback(ctx context.Context, req *cinemav1.SkipStereoFallbackRequest) (*cinemav1.SkipStereoFallbackResponse, error) {
	if err := a.authed(ctx); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.stereo.done(req.GetAudioTrackId()) == nil {
		a.stereo.skipped = append(a.stereo.skipped, req.GetAudioTrackId())
	}
	return &cinemav1.SkipStereoFallbackResponse{}, nil
}

// stereoAPI has stored tracks that wait for a stereo fallback, one list per file, and a Gateway that
// holds them.
func stereoAPI(files ...[]string) (*fakeAPI, *fakegateway.Gateway) {
	api, gw := newFakeAPI(), fakegateway.New(uploadTicket)
	api.stereo = stereoState{files: files, added: map[string]string{}}
	for _, id := range slices.Concat(files...) {
		gw.AddObject(id, []byte("surround "+id))
	}
	return api, gw
}

// waitStereo waits until no track waits, then checks which got a fallback and which were given up.
func (h *harness) waitStereo(t *testing.T, added, skipped []string) {
	t.Helper()
	waitFor(t, "the stereo work", func() bool {
		h.api.mu.Lock()
		defer h.api.mu.Unlock()
		return len(slices.Concat(h.api.stereo.files...)) == 0
	})
	h.shutdown()
	h.api.mu.Lock()
	defer h.api.mu.Unlock()
	if !slices.Equal(h.api.stereo.skipped, skipped) {
		t.Errorf("skipped %q, want %q", h.api.stereo.skipped, skipped)
	}
	if len(h.api.stereo.added) != len(added) {
		t.Errorf("added %v, want fallbacks for %q", h.api.stereo.added, added)
	}
	for _, id := range added {
		if _, got, _ := h.gateway.Object(h.api.stereo.added[id]); string(got) != "stereo surround "+id {
			t.Errorf("fallback of %s = %q, want its own track in stereo", id, got)
		}
	}
	if _, err := os.Stat(filepath.Join(h.dir, constants.StereoDirName)); !os.IsNotExist(err) {
		t.Errorf("the stereo folder is still there (%v)", err)
	}
}

// stereoConverter runs make in place of the real mix, and counts the runs per track.
type stereoConverter struct {
	copyConverter
	make func(ctx context.Context, track string) error
	runs atomic.Int32
}

func (c *stereoConverter) StereoFallback(ctx context.Context, src, dst string) error {
	c.runs.Add(1)
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := c.make(ctx, strings.TrimPrefix(string(data), "surround ")); err != nil {
		return err
	}
	return c.copyConverter.StereoFallback(ctx, src, dst)
}

// exitError is how a failed ffmpeg run ends, or one killed by a signal.
func exitError(t *testing.T, script string) error {
	t.Helper()
	err := exec.Command("sh", "-c", script).Run()
	if err == nil {
		t.Fatal("the script did not fail")
	}
	return fmt.Errorf("ffmpeg failed: %w", err)
}

func TestStoredSurroundTrackGetsAStereoFallback(t *testing.T) {
	if err := convert.CheckTools(); err != nil {
		t.Skip(err)
	}
	src := filepath.Join(t.TempDir(), "movie.mkv")
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=3:size=64x48:rate=10",
		"-f", "lavfi", "-i", "sine=duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "eac3", "-ac", "6", src).CombinedOutput(); err != nil {
		t.Fatalf("make sample: %v: %s", err, out)
	}
	converter := convert.New(1)
	hls, err := converter.Convert(context.Background(), src, t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	stored, err := os.ReadFile(hls.Tracks[0].Path)
	if err != nil {
		t.Fatal(err)
	}
	api, gw := stereoAPI([]string{"track-1"})
	gw.AddObject("track-1", stored)
	h := start(t, api, nil, 1, options{gateway: gw, converter: converter})
	waitFor(t, "the fallback", func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.stereo.added["track-1"] != ""
	})
	h.shutdown()

	commit, got, _ := gw.Object(api.stereo.added["track-1"])
	if commit.GetMimeType() != "video/mp4" {
		t.Errorf("stored as %s, want video/mp4", commit.GetMimeType())
	}
	// The API reads the whole moov from the first 64 KiB.
	if moov := strings.Index(string(got), "moov"); moov < 0 || strings.Index(string(got), "moof") > 64<<10 {
		t.Errorf("moov at %d, want it whole in the first 64 KiB", moov)
	}
	out := filepath.Join(t.TempDir(), "stereo.mp4")
	if err := os.WriteFile(out, got, 0o600); err != nil {
		t.Fatal(err)
	}
	probed, err := exec.Command("ffprobe", "-v", "error", "-show_entries", "stream=codec_name,profile,channels", "-of", "csv=p=0", out).Output()
	if err != nil || strings.TrimSpace(string(probed)) != "aac,LC,2" {
		t.Errorf("fallback streams = %q (%v), want one of two-channel AAC-LC", probed, err)
	}
	h.assertTempEmpty(t)
}

func TestNoStereoWorkMakesNothing(t *testing.T) {
	api, gw := stereoAPI()
	converter := &stereoConverter{}
	h := start(t, api, nil, 1, options{gateway: gw, converter: converter})
	waitFor(t, "three empty claims", func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.stereo.claims >= 3
	})
	h.waitStereo(t, nil, nil)
	if converter.runs.Load() != 0 || gw.Puts() != 0 {
		t.Errorf("ran %d mixes and stored %d chunks, want none", converter.runs.Load(), gw.Puts())
	}
}

func TestStereoWorkTakesTheNewestFileFirst(t *testing.T) {
	api, gw := stereoAPI([]string{"new-1", "new-2"}, []string{"old-1"})
	var order []string
	converter := &stereoConverter{make: func(_ context.Context, track string) error {
		order = append(order, track)
		return nil
	}}
	h := start(t, api, nil, 1, options{gateway: gw, converter: converter})
	h.waitStereo(t, []string{"new-1", "new-2", "old-1"}, nil)
	if want := []string{"new-1", "new-2", "old-1"}; !slices.Equal(order, want) {
		t.Errorf("made %q, want %q", order, want)
	}
}

func TestClaimedJobStopsStereoWorkAtOnce(t *testing.T) {
	api, gw := stereoAPI([]string{"track-1"})
	started := make(chan struct{}, 1)
	stopped := make(chan error, 1)
	converter := &stereoConverter{}
	converter.make = func(ctx context.Context, _ string) error {
		if converter.runs.Load() > 1 {
			return nil
		}
		started <- struct{}{}
		<-ctx.Done()
		stopped <- context.Cause(ctx)
		return context.Cause(ctx)
	}
	path, _ := localFile(t, 1024)
	h := start(t, api, localFetcher{path}, 1, options{gateway: gw, converter: converter})
	<-started
	api.mu.Lock()
	api.queue = append(api.queue, task("job-1", "link"))
	api.mu.Unlock()
	h.waitDone(t, 1)
	if err := <-stopped; !errors.Is(err, errJobFirst) {
		t.Errorf("stereo work stopped with %v, want it to make way for the job", err)
	}
	// The dropped track is claimed again once the job is over.
	h.waitStereo(t, []string{"track-1"}, nil)
}

func TestStereoWorkWaitsForJobsAndCopies(t *testing.T) {
	api := copyAPI(task("job-1", "link"))
	api.stereo = stereoState{files: [][]string{{"track-1"}}, added: map[string]string{}}
	gw := fakegateway.New(uploadTicket)
	gw.AddObject("track-1", []byte("surround track-1"))
	path, _ := localFile(t, 1024)
	encoding, finish := make(chan struct{}), make(chan struct{})
	var copied, early atomic.Bool
	converter := &stereoConverter{make: func(context.Context, string) error {
		if !copied.Load() {
			early.Store(true)
		}
		return nil
	}}
	h := start(t, api, localFetcher{path}, 1, options{
		gateway: gw, converter: converter,
		startCopies: func(context.Context, string, string, []convert.Copy) (copyRun, error) {
			close(encoding)
			<-finish
			return nil, convert.ErrNeedsGPU
		},
	})
	<-encoding
	// Several polls, in which an idle downloader would have made the fallback.
	time.Sleep(100 * time.Millisecond)
	copied.Store(true)
	close(finish)
	h.waitStereo(t, []string{"track-1"}, nil)
	if early.Load() {
		t.Error("made a stereo fallback before the job and its copies were done")
	}
}

func TestBadTrackIsGivenUpAndTheOthersAreMade(t *testing.T) {
	for _, tt := range []struct {
		name string
		// fail is what each mix of the bad track ends with, nil when its object is damaged or gone.
		fail   error
		object func(gw *fakegateway.Gateway)
		tries  int32
	}{
		{name: "cannot be decoded", fail: exitError(t, "exit 69"), tries: constants.StereoMaxErrors},
		{name: "has no audio", fail: convert.ErrNoAudio, tries: constants.StereoMaxErrors},
		{name: "kills ffmpeg", fail: exitError(t, "kill -9 $$"), tries: constants.StereoMaxDoubtfulErrors},
		{name: "hangs ffmpeg", fail: convert.ErrStalled, tries: constants.StereoMaxDoubtfulErrors},
		{name: "ends early in the storage", object: func(gw *fakegateway.Gateway) { gw.Damage("bad") }},
	} {
		t.Run(tt.name, func(t *testing.T) {
			api, gw := stereoAPI([]string{"bad", "good"}, []string{"old"})
			if tt.object != nil {
				tt.object(gw)
			}
			var bad atomic.Int32
			converter := &stereoConverter{make: func(_ context.Context, track string) error {
				if track != "bad" {
					return nil
				}
				bad.Add(1)
				return tt.fail
			}}
			h := start(t, api, nil, 1, options{gateway: gw, converter: converter, retryBackoff: time.Millisecond})
			h.waitStereo(t, []string{"good", "old"}, []string{"bad"})
			if bad.Load() != tt.tries {
				t.Errorf("mixed the bad track %d times, want %d", bad.Load(), tt.tries)
			}
		})
	}
}

func TestDoubtfulFailuresLeaveFFmpegItsOwnTries(t *testing.T) {
	const stalls = constants.StereoMaxDoubtfulErrors - 1
	broken := exitError(t, "exit 69")
	api, gw := stereoAPI([]string{"bad"})
	var mixes atomic.Int32
	converter := &stereoConverter{make: func(context.Context, string) error {
		if mixes.Add(1) <= stalls {
			return convert.ErrStalled
		}
		return broken
	}}
	h := start(t, api, nil, 1, options{gateway: gw, converter: converter, retryBackoff: time.Millisecond})
	h.waitStereo(t, nil, []string{"bad"})
	if want := int32(stalls + constants.StereoMaxErrors); mixes.Load() != want {
		t.Errorf("mixed the track %d times, want %d", mixes.Load(), want)
	}
}

func TestPassingFailuresNeverGiveATrackUp(t *testing.T) {
	// More failures in a row than any limit.
	const failures = 2 * constants.StereoMaxDoubtfulErrors
	refuse := func(code connect.Code) []error {
		return slices.Repeat([]error{connect.NewError(code, "not now")}, failures)
	}
	recoverAfter := func(set func(on bool)) func() {
		set(true)
		return func() {
			time.Sleep(100 * time.Millisecond)
			set(false)
		}
	}
	for _, tt := range []struct {
		name string
		// set breaks something, and may return what repairs it.
		set func(api *fakeAPI, gw *fakegateway.Gateway) func()
		// diskFull makes the first mixes meet a full scratch disk.
		diskFull bool
		mixes    int32
	}{
		{name: "the API is down at the claim", mixes: 1, set: func(api *fakeAPI, _ *fakegateway.Gateway) func() {
			api.stereo.claimErrs = refuse(connect.CodeUnavailable)
			return nil
		}},
		{name: "the library is full", mixes: 1, set: func(api *fakeAPI, _ *fakegateway.Gateway) func() {
			api.stereo.prepareErrs = refuse(connect.CodeResourceExhausted)
			return nil
		}},
		{name: "the API is down at the add", mixes: 1, set: func(api *fakeAPI, _ *fakegateway.Gateway) func() {
			api.stereo.addErrs = refuse(connect.CodeUnavailable)
			return nil
		}},
		{name: "the upload is gone at the add", mixes: 1, set: func(api *fakeAPI, _ *fakegateway.Gateway) func() {
			api.stereo.addErrs = refuse(connect.CodeNotFound)
			return nil
		}},
		{name: "the storage is full", mixes: 1, set: func(_ *fakeAPI, gw *fakegateway.Gateway) func() { return recoverAfter(gw.SetFull) }},
		{name: "the storage is down", mixes: 1, set: func(_ *fakeAPI, gw *fakegateway.Gateway) func() { return recoverAfter(gw.SetDown) }},
		{name: "the scratch disk is full", mixes: failures + 1, diskFull: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			api, gw := stereoAPI([]string{"track-1"})
			converter := &stereoConverter{}
			converter.make = func(context.Context, string) error {
				if tt.diskFull && converter.runs.Load() <= failures {
					return fmt.Errorf("%w: %w", exitError(t, "exit 1"), syscall.ENOSPC)
				}
				return nil
			}
			var repair func()
			if tt.set != nil {
				repair = tt.set(api, gw)
			}
			h := start(t, api, nil, 1, options{gateway: gw, converter: converter, retryBackoff: time.Millisecond})
			if repair != nil {
				repair()
			}
			h.waitStereo(t, []string{"track-1"}, nil)
			if got := converter.runs.Load(); got != tt.mixes {
				t.Errorf("mixed the track %d times, want %d", got, tt.mixes)
			}
		})
	}
}

func TestRefusedStereoFallbackEndsAsTheAPISays(t *testing.T) {
	for _, tt := range []struct {
		name    string
		err     error
		times   int
		added   []string
		skipped []string
	}{
		// The fake still hands the track out, so it is made again.
		{"not waiting", connect.NewError(connect.CodeFailedPrecondition, "replaced"), constants.StereoMaxErrors, []string{"track-1"}, nil},
		{"refused as a file", connect.NewError(connect.CodeInvalidArgument, "not AAC"), constants.StereoMaxErrors, nil, []string{"track-1"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			api, gw := stereoAPI([]string{"track-1"})
			api.stereo.addErrs = slices.Repeat([]error{tt.err}, tt.times)
			h := start(t, api, nil, 1, options{gateway: gw, retryBackoff: time.Millisecond})
			h.waitStereo(t, tt.added, tt.skipped)
		})
	}
}

func TestStereoWorkLeavesNothingBehind(t *testing.T) {
	dir := t.TempDir()
	// What a kill leaves.
	left := filepath.Join(dir, constants.StereoDirName, constants.SourceDirName)
	if err := os.MkdirAll(left, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(left, constants.StereoFileName), []byte("half"), 0o600); err != nil {
		t.Fatal(err)
	}
	api, gw := stereoAPI()
	h := start(t, api, nil, 1, options{gateway: gw, dir: dir})
	waitFor(t, "a claim", func() bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.stereo.claims > 0
	})
	h.assertTempEmpty(t)

	gw.AddObject("track-1", []byte("surround track-1"))
	mixing := make(chan struct{})
	h.shutdown()
	api.stereo.files = [][]string{{"track-1"}}
	h = start(t, api, nil, 1, options{gateway: gw, dir: dir, converter: &stereoConverter{make: func(ctx context.Context, _ string) error {
		close(mixing)
		<-ctx.Done()
		return context.Cause(ctx)
	}}})
	<-mixing
	h.shutdown()
	h.assertTempEmpty(t)
	if len(api.stereo.added) != 0 || len(api.stereo.skipped) != 0 {
		t.Errorf("added %v and skipped %v at a stop, want neither", api.stereo.added, api.stereo.skipped)
	}
}
