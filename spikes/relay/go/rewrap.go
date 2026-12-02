package main

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"time"
)

// handleRewrap pipes the stream through ffmpeg into fragmented MP4 with no
// video re-encode. The output has no length and no byte ranges, so seeking is
// done by reloading with ?t=seconds, which ffmpeg turns into an input seek
// that reads the relay's own /stream URL with ranges.
func (r *relay) handleRewrap(w http.ResponseWriter, req *http.Request) {
	id := req.PathValue("id")
	if r.get(id) == nil {
		http.NotFound(w, req)
		return
	}
	t, _ := strconv.ParseFloat(req.URL.Query().Get("t"), 64)
	in := fmt.Sprintf("http://%s/stream/%s", req.Host, id)
	args := []string{"-hide_banner", "-loglevel", "error"}
	if t > 0 {
		args = append(args, "-ss", strconv.FormatFloat(t, 'f', 3, 64))
	}
	args = append(args, "-i", in, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy")
	// Browsers play AAC and Opus but not AC3, DTS, or TrueHD, which are common in
	// MKV releases. audio=aac re-encodes only the audio, which is cheap.
	if req.URL.Query().Get("audio") == "aac" {
		args = append(args, "-c:a", "aac", "-b:a", "192k", "-ac", "2")
	} else {
		args = append(args, "-c:a", "copy")
	}
	args = append(args, "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1")

	cmd := exec.CommandContext(req.Context(), "ffmpeg", args...)
	cmd.Stdout = w
	cmd.Stderr = os.Stderr
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Cache-Control", "no-store")
	t0 := time.Now()
	log.Printf("rewrap %s from t=%.1f", id, t)
	if err := cmd.Start(); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	log.Printf("rewrap %s ffmpeg pid %d", id, cmd.Process.Pid)
	err := cmd.Wait()
	log.Printf("rewrap %s ended after %s: %v", id, time.Since(t0).Round(time.Millisecond), err)
}
