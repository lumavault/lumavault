package worker

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// hlsConverter copies the source and reports the given audio tracks, writing a video piece and
// one audio piece per track, or fails with err.
type hlsConverter struct {
	copyConverter
	tracks []convert.AudioTrack
	err    error
}

func (c hlsConverter) Convert(_ context.Context, src, dir, _ string) (convert.HLS, error) {
	if c.err != nil {
		return convert.HLS{}, c.err
	}
	return writeHLS(src, dir, c.tracks)
}

func TestMultiAudioDownloadStoresHLSCopies(t *testing.T) {
	path, data := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	tracks := []convert.AudioTrack{
		{StreamIndex: 1, Language: "hi", Label: "Hindi", Codec: "eac3", Channels: 6, Default: true},
		{StreamIndex: 2, Language: "ta", Codec: "aac", Channels: 2},
	}
	h := start(t, api, localFetcher{path}, 1, options{converter: hlsConverter{tracks: tracks}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	finish := api.finishes["job-1"]
	if _, got, ok := h.gateway.Object(finish.GetHlsVideoObjectId()); !ok || string(got) != string(data) {
		t.Error("the HLS video piece was not stored")
	}
	if len(finish.GetAudioTracks()) != len(tracks) {
		t.Fatalf("finished with %d audio tracks, want %d", len(finish.GetAudioTracks()), len(tracks))
	}
	for i, got := range finish.GetAudioTracks() {
		want := tracks[i]
		if int(got.GetStreamIndex()) != want.StreamIndex || got.GetLanguage() != want.Language || got.GetLabel() != want.Label ||
			got.GetCodec() != want.Codec || int(got.GetChannels()) != want.Channels || got.GetIsDefault() != want.Default {
			t.Errorf("track %d = %v, want %+v", i, got, want)
		}
		if _, stored, ok := h.gateway.Object(got.GetObjectId()); !ok || string(stored) != "audio "+want.Language {
			t.Errorf("track %d audio copy = %q, want it stored", i, stored)
		}
		fallback := got.GetAacFallbackObjectId()
		if want.Codec == "aac" {
			if fallback != "" {
				t.Errorf("AAC track %d sent fallback %q, want none", i, fallback)
			}
		} else if _, stored, ok := h.gateway.Object(fallback); !ok || string(stored) != "fallback "+want.Language {
			t.Errorf("track %d AAC fallback = %q, want it stored", i, stored)
		}
	}
	h.assertTempEmpty(t)
}

func TestSingleAudioDownloadStoresHLS(t *testing.T) {
	path, data := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	h := start(t, api, localFetcher{path}, 1, options{})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	finish := api.finishes["job-1"]
	if _, got, ok := h.gateway.Object(finish.GetHlsVideoObjectId()); !ok || string(got) != string(data) {
		t.Error("the HLS video piece was not stored")
	}
	got := finish.GetAudioTracks()
	if len(got) != 1 || got[0].GetLanguage() != copyAudio.Language {
		t.Fatalf("audio tracks = %v, want the one track", got)
	}
	if _, stored, ok := h.gateway.Object(got[0].GetObjectId()); !ok || string(stored) != "audio en" {
		t.Errorf("audio piece = %q, want it stored", stored)
	}
	h.assertTempEmpty(t)
}

func TestSilentDownloadBlamesTheRelease(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	h := start(t, api, localFetcher{path}, 1, options{converter: hlsConverter{err: convert.ErrNoAudio}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	want := []cinemav1.DownloadFailureKind{cinemav1.DownloadFailureKind_DOWNLOAD_FAILURE_KIND_RELEASE}
	if got := api.failKinds["job-1"]; !slices.Equal(got, want) {
		t.Errorf("kinds = %v, want %v", got, want)
	}
	if fails := api.failures["job-1"]; len(fails) != 1 || !strings.Contains(fails[0], "no audio track") {
		t.Errorf("failures = %q, want one naming the missing audio", fails)
	}
	if puts := h.gateway.Puts(); puts != 0 {
		t.Errorf("uploaded %d chunks, want none", puts)
	}
	h.assertTempEmpty(t)
}

func TestFailedHLSCopiesFailTheCandidate(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	h := start(t, api, localFetcher{path}, 1, options{converter: hlsConverter{err: errors.New("bad audio")}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	if fails := api.failures["job-1"]; len(fails) != 1 || !strings.Contains(fails[0], "bad audio") {
		t.Errorf("failures = %q, want one for the HLS copies", fails)
	}
	if _, ok := api.finished["job-1"]; ok {
		t.Error("job finished, want it failed")
	}
	if puts := h.gateway.Puts(); puts != 0 {
		t.Errorf("uploaded %d chunks, want none", puts)
	}
	h.assertTempEmpty(t)
}
