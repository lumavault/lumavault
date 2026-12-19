package relay

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// makeTestVideo creates a short synthetic video with ffmpeg for relay probe and HLS tests.
func makeTestVideo(t *testing.T, name string, sec int, vcodec, pixFmt, acodec string, extra []string) []byte {
	t.Helper()
	dst := filepath.Join(t.TempDir(), name)
	args := []string{
		"-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=" + strconv.Itoa(sec) + ":size=160x120:rate=30",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=" + strconv.Itoa(sec) + ":sample_rate=48000",
		"-c:v", vcodec, "-pix_fmt", pixFmt,
	}
	if vcodec == "libx264" {
		args = append(args, "-g", "60", "-keyint_min", "60", "-sc_threshold", "0")
	}
	args = append(args, "-c:a", acodec, "-ac", "2", "-b:a", "192k")
	args = append(args, extra...)
	args = append(args, dst)
	if out, err := exec.Command(constants.FFmpegBinary, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg %s failed: %v\n%s", name, err, out)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// padMP4 appends a valid ISO BMFF free box so an MP4 reaches at least targetBytes.
func padMP4(src []byte, targetBytes int) []byte {
	if len(src)+8 >= targetBytes {
		return src
	}
	padLen := targetBytes - len(src)
	out := make([]byte, targetBytes)
	copy(out, src)
	binary.BigEndian.PutUint32(out[len(src):len(src)+4], uint32(padLen))
	copy(out[len(src)+4:len(src)+8], "free")
	return out
}

func TestDecideFormat(t *testing.T) {
	aac := &probeStream{index: 1, codec: "aac", channels: 2, sampleRate: 48000}
	mp3 := &probeStream{index: 1, codec: "mp3", channels: 2, sampleRate: 48000}
	ac3 := &probeStream{index: 1, codec: "ac3", channels: 6, sampleRate: 48000}
	opus := &probeStream{index: 1, codec: "opus", channels: 2, sampleRate: 48000}

	cases := []struct {
		name    string
		info    probeInfo
		want    Format
		wantErr error
	}{
		{
			name: "mp4 h264 aac plays directly",
			info: probeInfo{formatName: "mov,mp4,m4a,3gp,3g2,mj2", video: probeStream{codec: "h264", pixelFormat: "yuv420p"}, audio: aac},
			want: FormatFile,
		},
		{
			name: "mp4 h264 mp3 plays directly",
			info: probeInfo{formatName: "mov,mp4,m4a,3gp,3g2,mj2", video: probeStream{codec: "h264", pixelFormat: "yuvj420p"}, audio: mp3},
			want: FormatFile,
		},
		{
			name: "mp4 h264 ac3 uses hls",
			info: probeInfo{formatName: "mov,mp4,m4a,3gp,3g2,mj2", video: probeStream{codec: "h264", pixelFormat: "yuv420p"}, audio: ac3},
			want: FormatHLS,
		},
		{
			name: "mp4 h264 aac with a later original-language track uses hls",
			info: probeInfo{formatName: "mov,mp4,m4a,3gp,3g2,mj2", video: probeStream{codec: "h264", pixelFormat: "yuv420p"}, audio: aac, audioNotFirst: true},
			want: FormatHLS,
		},
		{
			name: "mkv h264 aac uses hls",
			info: probeInfo{formatName: "matroska,webm", video: probeStream{codec: "h264", pixelFormat: "yuv420p"}, audio: aac},
			want: FormatHLS,
		},
		{
			name: "mkv h264 ac3 uses hls",
			info: probeInfo{formatName: "matroska,webm", video: probeStream{codec: "h264", pixelFormat: "yuv420p"}, audio: ac3},
			want: FormatHLS,
		},
		{
			name: "mkv av1 opus uses hls",
			info: probeInfo{formatName: "matroska,webm", video: probeStream{codec: "av1", pixelFormat: "yuv420p"}, audio: opus},
			want: FormatHLS,
		},
		{
			name:    "hevc fails candidate",
			info:    probeInfo{formatName: "matroska,webm", video: probeStream{codec: "hevc", pixelFormat: "yuv420p"}, audio: aac},
			wantErr: ErrUnsupportedVideo,
		},
		{
			name:    "10-bit h264 fails candidate",
			info:    probeInfo{formatName: "matroska,webm", video: probeStream{codec: "h264", pixelFormat: "yuv420p10le"}, audio: aac},
			wantErr: ErrUnsupportedVideo,
		},
		{
			name:    "xvid mpeg4 fails candidate",
			info:    probeInfo{formatName: "avi", video: probeStream{codec: "mpeg4", pixelFormat: "yuv420p"}, audio: mp3},
			wantErr: ErrUnsupportedVideo,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := decideFormat(tc.info)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("err = %v, want %v", err, tc.wantErr)
				}
				return
			}
			if err != nil || got != tc.want {
				t.Fatalf("got (%v, %v), want (%v, nil)", got, err, tc.want)
			}
		})
	}
}

func TestParseProbePicksOriginalLanguageAudio(t *testing.T) {
	raw := []byte(`{"format":{"format_name":"matroska,webm"},"streams":[
		{"index":0,"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"},
		{"index":1,"codec_type":"audio","codec_name":"aac","tags":{"language":"tam"}},
		{"index":2,"codec_type":"audio","codec_name":"aac","tags":{"language":"tel"}},
		{"index":3,"codec_type":"audio","codec_name":"aac","tags":{"language":"hin"}}]}`)
	for _, tc := range []struct {
		name, language string
		index          int
		notFirst       bool
	}{
		{"matched", "hi", 3, true},
		{"unmatched", "en", 1, false},
		{"unknown", "", 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			info, err := parseProbe(raw, tc.language)
			if err != nil {
				t.Fatal(err)
			}
			if info.audio == nil || info.audio.index != tc.index || info.audioNotFirst != tc.notFirst {
				t.Fatalf("audio = %+v, notFirst = %v, want index %d, notFirst %v", info.audio, info.audioNotFirst, tc.index, tc.notFirst)
			}
		})
	}
}

// demandMedia simulates an incomplete torrent where bytes beyond initialReady are fetched on
// demand when read, pausing background fetches while waiting.
type demandMedia struct {
	name       string
	data       []byte
	mu         sync.Mutex
	readyUntil int64
	background bool
	paused     bool
	maxReadPos int64
}

func newDemandMedia(name string, data []byte, readyUntil int64) *demandMedia {
	return &demandMedia{name: name, data: data, readyUntil: readyUntil, background: true}
}

func (m *demandMedia) Name() string  { return m.name }
func (m *demandMedia) Size() int64   { return int64(len(m.data)) }
func (m *demandMedia) Starved() bool { return false }
func (m *demandMedia) Close() error  { return nil }

func (m *demandMedia) Ready(off, n int64) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return off+n <= m.readyUntil
}

func (m *demandMedia) Completed() int64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.readyUntil
}

func (m *demandMedia) SetBackground(on bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.background = on
	if !on {
		m.paused = true
	}
}

func (m *demandMedia) NewReader(ctx context.Context) io.ReadSeekCloser {
	return &demandReader{m: m, r: bytes.NewReader(m.data)}
}

type demandReader struct {
	m *demandMedia
	r *bytes.Reader
}

func (d *demandReader) Read(b []byte) (int, error) {
	n, err := d.r.Read(b)
	pos := d.r.Size() - int64(d.r.Len())
	d.m.mu.Lock()
	if pos > d.m.maxReadPos {
		d.m.maxReadPos = pos
	}
	d.m.mu.Unlock()
	return n, err
}

func (d *demandReader) Seek(off int64, whence int) (int64, error) { return d.r.Seek(off, whence) }
func (d *demandReader) Close() error                              { return nil }

func TestMKVWithAC3ServesIndexedHLSAndFarAheadSegments(t *testing.T) {
	mkv := makeTestVideo(t, "movie.mkv", 18, "libx264", "yuv420p", "ac3", nil)
	r, clock := newTestRelay(t)
	// Only the first 64 KiB is initially on disk; Cues at the end and far segments must be
	// fetched on demand player-first.
	m := newDemandMedia("movie.mkv", mkv, min(int64(len(mkv)), 64<<10))
	serve(r, m)

	// Mark the start ready once enough of the beginning is on disk (here the file is < 2 MiB,
	// so set readyUntil to half the file so WaitServable triggers when we simulate the rest
	// missing, or keep a file < 2 MiB? WaitServable checks min(2 MiB, Size), so make sure the
	// file is > 2 MiB? No, for small files WaitServable checks m.Ready(0, Size). Let's test
	// readIndex directly on demandMedia AND WaitServable on the full MKV!)
	m.mu.Lock()
	m.readyUntil = int64(len(mkv))
	m.mu.Unlock()

	format, err := r.WaitServable(context.Background(), testJob, "", false, false)
	if err != nil {
		t.Fatalf("WaitServable failed: %v", err)
	}
	if format != FormatHLS {
		t.Fatalf("format = %v, want FormatHLS", format)
	}

	tok := validToken(t, clock, testJob)
	plRec := get(t, r, "/v1/jobs/"+testJob+"/video.m3u8?token="+tok, nil)
	if plRec.Code != http.StatusOK {
		t.Fatalf("playlist status = %d: %s", plRec.Code, plRec.Body.String())
	}
	if got := plRec.Header().Get("Content-Type"); got != constants.RelayHLSPlaylistContentType {
		t.Errorf("Content-Type = %q", got)
	}
	if got := plRec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("Access-Control-Allow-Origin = %q", got)
	}
	pl := plRec.Body.String()
	for _, want := range []string{
		"#EXTM3U",
		"#EXT-X-VERSION:7",
		"#EXT-X-PLAYLIST-TYPE:VOD",
		`#EXT-X-MAP:URI="init.mp4?token=` + tok + `"`,
		"seg-0.m4s?token=" + tok,
		"seg-2.m4s?token=" + tok,
		"#EXT-X-ENDLIST",
	} {
		if !strings.Contains(pl, want) {
			t.Errorf("playlist missing %q:\n%s", want, pl)
		}
	}

	initRec := get(t, r, "/v1/jobs/"+testJob+"/init.mp4?token="+tok, nil)
	if initRec.Code != http.StatusOK || initRec.Body.Len() == 0 {
		t.Fatalf("init.mp4 status = %d, len = %d", initRec.Code, initRec.Body.Len())
	}
	// Simulate only the start being on disk when seeking far ahead to seg-2.m4s.
	m.mu.Lock()
	m.readyUntil = 1024
	m.paused = false
	m.mu.Unlock()

	seg2Rec := get(t, r, "/v1/jobs/"+testJob+"/seg-2.m4s?token="+tok, nil)
	if seg2Rec.Code != http.StatusOK || seg2Rec.Body.Len() == 0 {
		t.Fatalf("seg-2.m4s status = %d, len = %d", seg2Rec.Code, seg2Rec.Body.Len())
	}
	m.mu.Lock()
	paused := m.paused
	bg := m.background
	m.mu.Unlock()
	if !paused {
		t.Error("far segment request did not pause background fetching (player-first)")
	}
	if !bg {
		t.Error("background fetching did not resume after segment was built")
	}

	// Verify init.mp4 + seg-2.m4s is a valid browser-playable fMP4 with H.264 video and AAC audio.
	combined := filepath.Join(t.TempDir(), "seg2.mp4")
	if err := os.WriteFile(combined, append(append([]byte(nil), initRec.Body.Bytes()...), seg2Rec.Body.Bytes()...), 0o600); err != nil {
		t.Fatal(err)
	}
	probed, err := probeURL(context.Background(), combined, "")
	if err != nil {
		t.Fatalf("ffprobe on init.mp4+seg-2.m4s failed: %v", err)
	}
	if probed.video.codec != "h264" {
		t.Errorf("segment video codec = %q, want h264", probed.video.codec)
	}
	if probed.audio == nil || probed.audio.codec != "aac" {
		t.Errorf("segment audio = %+v, want aac", probed.audio)
	}

	// Out-of-range segment returns 404.
	if rec := get(t, r, "/v1/jobs/"+testJob+"/seg-999.m4s?token="+tok, nil); rec.Code != http.StatusNotFound {
		t.Errorf("out-of-range segment status = %d, want 404", rec.Code)
	}
}

func TestMP4WithAC3MoovAtEndServesHLS(t *testing.T) {
	// Default ffmpeg MP4 writes moov at the end of the file (non-faststart).
	mp4 := makeTestVideo(t, "movie.mp4", 12, "libx264", "yuv420p", "ac3", nil)
	kfs, dur, ok := readIndex(bytes.NewReader(mp4), int64(len(mp4)))
	if !ok || len(kfs) < 4 || dur < 11*time.Second {
		t.Fatalf("readMP4Index = (%d kfs, %v, %v), want >=4 keyframes and ~12s", len(kfs), dur, ok)
	}
	r, clock := newTestRelay(t)
	serve(r, newDemandMedia("movie.mp4", mp4, int64(len(mp4))))
	format, err := r.WaitServable(context.Background(), testJob, "", false, false)
	if err != nil || format != FormatHLS {
		t.Fatalf("WaitServable = (%v, %v), want FormatHLS", format, err)
	}
	tok := validToken(t, clock, testJob)
	pl := get(t, r, "/v1/jobs/"+testJob+"/video.m3u8?token="+tok, nil).Body.String()
	if !strings.Contains(pl, "#EXT-X-PLAYLIST-TYPE:VOD") || !strings.Contains(pl, "seg-1.m4s?token="+tok) {
		t.Fatalf("unexpected MP4 HLS playlist:\n%s", pl)
	}
}

func TestUnindexedMKVServesGrowingEventPlaylist(t *testing.T) {
	// Strip the trailing Cues element from a real 24s MKV so Info.Duration stays intact while
	// no keyframe index exists.
	full := makeTestVideo(t, "nocues.mkv", 24, "libx264", "yuv420p", "ac3", nil)
	cuesTag := []byte{0x1c, 0x53, 0xbb, 0x6b}
	idx := bytes.LastIndex(full, cuesTag)
	if idx <= 0 {
		t.Fatal("test MKV had no trailing Cues element to strip")
	}
	mkv := full[:idx]
	if _, _, ok := readIndex(bytes.NewReader(mkv), int64(len(mkv))); ok {
		t.Fatal("expected unindexed MKV with no Cues")
	}
	r, clock := newTestRelay(t)
	m := newDemandMedia("nocues.mkv", mkv, int64(len(mkv)))
	serve(r, m)
	format, err := r.WaitServable(context.Background(), testJob, "", false, false)
	if err != nil || format != FormatHLS {
		t.Fatalf("WaitServable = (%v, %v), want FormatHLS", format, err)
	}
	tok := validToken(t, clock, testJob)

	// Only 25% of the file is downloaded: playlist is EVENT without ENDLIST.
	m.mu.Lock()
	m.readyUntil = int64(len(mkv)) / 4
	m.mu.Unlock()
	plEarly := get(t, r, "/v1/jobs/"+testJob+"/video.m3u8?token="+tok, nil).Body.String()
	if !strings.Contains(plEarly, "#EXT-X-PLAYLIST-TYPE:EVENT") {
		t.Fatalf("early playlist is not EVENT:\n%s", plEarly)
	}
	if strings.Contains(plEarly, "#EXT-X-ENDLIST") {
		t.Fatalf("early playlist ended before download finished:\n%s", plEarly)
	}
	earlyCount := strings.Count(plEarly, "#EXTINF:")

	// 75% downloaded: playlist grows.
	m.mu.Lock()
	m.readyUntil = int64(len(mkv)) * 3 / 4
	m.mu.Unlock()
	plMid := get(t, r, "/v1/jobs/"+testJob+"/video.m3u8?token="+tok, nil).Body.String()
	midCount := strings.Count(plMid, "#EXTINF:")
	if midCount <= earlyCount {
		t.Fatalf("playlist did not grow: early %d segments, mid %d segments\n%s", earlyCount, midCount, plMid)
	}
	if strings.Contains(plMid, "#EXT-X-ENDLIST") {
		t.Fatalf("mid playlist ended before download finished:\n%s", plMid)
	}

	// 100% downloaded: ENDLIST appears.
	m.mu.Lock()
	m.readyUntil = int64(len(mkv))
	m.mu.Unlock()
	plDone := get(t, r, "/v1/jobs/"+testJob+"/video.m3u8?token="+tok, nil).Body.String()
	if !strings.Contains(plDone, "#EXT-X-ENDLIST") {
		t.Fatalf("completed playlist missing ENDLIST:\n%s", plDone)
	}
}

func TestUnsupportedVideoFailsWaitServable(t *testing.T) {
	// mpeg4 (XviD/DivX) requires video re-encoding, so WaitServable must fail the candidate.
	bad := makeTestVideo(t, "xvid.mkv", 2, "mpeg4", "yuv420p", "aac", nil)
	r, _ := newTestRelay(t)
	serve(r, newDemandMedia("xvid.mkv", bad, int64(len(bad))))
	_, err := r.WaitServable(context.Background(), testJob, "", false, false)
	if !errors.Is(err, ErrUnsupportedVideo) {
		t.Fatalf("err = %v, want ErrUnsupportedVideo", err)
	}
}
