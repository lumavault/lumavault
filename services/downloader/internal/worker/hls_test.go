package worker

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/lumavault/lumavault/services/downloader/internal/convert"
)

// hlsConverter copies the source and reports the given audio tracks, writing a video copy and
// one audio copy per track into dir, or fails with err.
type hlsConverter struct {
	copyConverter
	tracks []convert.AudioTrack
	err    error
}

func (c hlsConverter) HLS(_ context.Context, _, dir string) (convert.HLS, error) {
	if c.err != nil {
		return convert.HLS{}, c.err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return convert.HLS{}, err
	}
	out := convert.HLS{VideoPath: filepath.Join(dir, "video.mp4")}
	if err := os.WriteFile(out.VideoPath, []byte("video only"), 0o600); err != nil {
		return convert.HLS{}, err
	}
	for _, track := range c.tracks {
		track.Path = filepath.Join(dir, "audio."+strconv.Itoa(track.StreamIndex)+".mp4")
		if err := os.WriteFile(track.Path, []byte("audio "+track.Language), 0o600); err != nil {
			return convert.HLS{}, err
		}
		out.Tracks = append(out.Tracks, track)
	}
	return out, nil
}

func TestMultiAudioDownloadStoresHLSCopies(t *testing.T) {
	path, data := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	tracks := []convert.AudioTrack{
		{StreamIndex: 1, Language: "hi", Label: "Hindi", Codec: "aac", Channels: 6, Default: true},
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
	}
	h.assertTempEmpty(t)
}

func TestSingleAudioDownloadStoresOnlyTheFile(t *testing.T) {
	path, _ := localFile(t, 1024)
	api := newFakeAPI(task("job-1", "https://example.com/movie.mp4"))
	h := start(t, api, localFetcher{path}, 1, options{})
	h.waitDone(t, 1)
	h.shutdown()
	api.mu.Lock()
	defer api.mu.Unlock()

	finish := api.finishes["job-1"]
	if finish.GetHlsVideoObjectId() != "" {
		t.Error("finished with an HLS video copy, want none")
	}
	got := finish.GetAudioTracks()
	if len(got) != 1 || got[0].GetLanguage() != copyAudio.Language || got[0].GetObjectId() != "" {
		t.Errorf("audio tracks = %v, want the one track with no copy", got)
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
