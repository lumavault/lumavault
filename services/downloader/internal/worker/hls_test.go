package worker

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// hlsConverter copies the source and reports the given audio tracks, writing a video piece and
// one audio piece per track, or fails with err.
type hlsConverter struct {
	copyConverter
	tracks []convert.AudioTrack
	err    error
}

func (c hlsConverter) Convert(_ context.Context, src, dst, hlsDir, _ string) (convert.HLS, error) {
	if c.err != nil {
		return convert.HLS{}, c.err
	}
	data, err := os.ReadFile(src)
	if err != nil {
		return convert.HLS{}, err
	}
	if err := os.WriteFile(dst, data, 0o600); err != nil {
		return convert.HLS{}, err
	}
	return writeHLS(hlsDir, c.tracks)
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
	if _, got, ok := h.gateway.Object(finish.GetObjectId()); !ok || string(got) != string(data) {
		t.Error("the converted file was not stored")
	}
	if _, got, ok := h.gateway.Object(finish.GetHlsVideoObjectId()); !ok || string(got) != "video only" {
		t.Errorf("HLS video copy = %q, want it stored", got)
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
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	h := start(t, api, localFetcher{path}, 1, options{})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	finish := api.finishes["job-1"]
	if _, got, ok := h.gateway.Object(finish.GetHlsVideoObjectId()); !ok || string(got) != "video only" {
		t.Errorf("HLS video piece = %q, want it stored", got)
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

func TestSilentDownloadStoresHLSVideoWithNoTracks(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	h := start(t, api, localFetcher{path}, 1, options{converter: hlsConverter{}})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	finish := api.finishes["job-1"]
	if _, got, ok := h.gateway.Object(finish.GetHlsVideoObjectId()); !ok || string(got) != "video only" {
		t.Errorf("HLS video piece = %q, want it stored", got)
	}
	if n := len(finish.GetAudioTracks()); n != 0 {
		t.Errorf("finished with %d audio tracks, want none", n)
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
