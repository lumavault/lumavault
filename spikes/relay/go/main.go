// Command relay is a throwaway spike for LUM-155. It downloads a torrent or an
// HTTP(S) file to a temp folder and serves the video at a local URL with byte
// ranges while the download is still running.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// source is one opened stream: a torrent file or an HTTP(S) download.
type source interface {
	Name() string
	Size() int64
	// NewReader returns a reader that blocks until the bytes it needs have
	// arrived, and raises the priority of the region around its position.
	NewReader(ctx context.Context) io.ReadSeekCloser
	Status() status
	Close()
}

type status struct {
	Kind       string     `json:"kind"`
	Name       string     `json:"name"`
	Size       int64      `json:"size"`
	Downloaded int64      `json:"downloaded"`
	RateBps    int64      `json:"rateBps"`
	Peers      int        `json:"peers"`
	Have       [][2]int64 `json:"have"`
	Dir        string     `json:"dir"`
}

type relay struct {
	dir       string
	rate      int64
	noWebseed bool
	webDir    string
	mu        sync.Mutex
	sources   map[string]source
	bySrc     map[string]string
	nextID    int
	torrentCl *torrentClient
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8790", "listen address, localhost only by default")
	dir := flag.String("dir", "", "temp folder for downloads (default: a new folder under the OS temp dir)")
	rate := flag.Int64("rate", 0, "download limit in bytes per second, 0 for none")
	web := flag.String("web", "../web", "folder holding the test page")
	noWebseed := flag.Bool("no-webseed", false, "ignore HTTP web seeds in torrents, so only real peers are used")
	flag.Int64Var(&readahead, "readahead", readahead, "torrent readahead in bytes past the read position")
	flag.Parse()

	if *dir == "" {
		d, err := os.MkdirTemp("", "relay-go-")
		if err != nil {
			log.Fatal(err)
		}
		*dir = d
	}
	r := &relay{dir: *dir, rate: *rate, noWebseed: *noWebseed, webDir: *web, sources: map[string]source{}, bySrc: map[string]string{}}

	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServer(http.Dir(*web)))
	mux.HandleFunc("GET /open", r.handleOpen)
	mux.HandleFunc("GET /stream/{id}", r.handleStream)
	mux.HandleFunc("GET /rewrap/{id}", r.handleRewrap)
	mux.HandleFunc("GET /status/{id}", r.handleStatus)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })

	log.Printf("go relay on http://%s (temp dir %s, rate limit %d B/s)", *addr, *dir, *rate)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

// handleOpen starts (or reuses) a download. The src query is a magnet link, a
// .torrent URL or path, or any other HTTP(S) URL.
func (r *relay) handleOpen(w http.ResponseWriter, req *http.Request) {
	src := strings.TrimSpace(req.URL.Query().Get("src"))
	if src == "" {
		http.Error(w, "missing src", http.StatusBadRequest)
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if id, ok := r.bySrc[src]; ok {
		writeJSON(w, openResponse(id, r.sources[id]))
		return
	}
	r.nextID++
	id := strconv.Itoa(r.nextID)
	t0 := time.Now()
	var s source
	var err error
	ctx, cancel := context.WithTimeout(req.Context(), 2*time.Minute)
	defer cancel()
	if isTorrent(src) {
		if r.torrentCl == nil {
			r.torrentCl, err = newTorrentClient(filepath.Join(r.dir, "torrent"), r.rate, r.noWebseed)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
		}
		s, err = r.torrentCl.open(ctx, src)
	} else {
		s, err = openHTTP(ctx, src, filepath.Join(r.dir, "http", id), r.rate)
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	r.sources[id] = s
	r.bySrc[src] = id
	log.Printf("opened %s as %s (%s, %d bytes) in %s", src, id, s.Name(), s.Size(), time.Since(t0).Round(time.Millisecond))
	writeJSON(w, openResponse(id, s))
}

func isTorrent(src string) bool {
	return strings.HasPrefix(src, "magnet:") || strings.HasSuffix(strings.SplitN(src, "?", 2)[0], ".torrent")
}

func openResponse(id string, s source) map[string]any {
	return map[string]any{
		"id":        id,
		"name":      s.Name(),
		"size":      s.Size(),
		"streamUrl": "/stream/" + id,
		"rewrapUrl": "/rewrap/" + id,
		"statusUrl": "/status/" + id,
	}
}

func (r *relay) get(id string) source {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.sources[id]
}

// handleStream serves the file with HTTP 206 ranges. ServeContent does the
// range parsing; the reader blocks until the needed pieces arrive.
func (r *relay) handleStream(w http.ResponseWriter, req *http.Request) {
	s := r.get(req.PathValue("id"))
	if s == nil {
		http.NotFound(w, req)
		return
	}
	rd := s.NewReader(req.Context())
	defer rd.Close()
	t0 := time.Now()
	log.Printf("stream %s range=%q", req.PathValue("id"), req.Header.Get("Range"))
	w.Header().Set("Content-Type", contentType(s.Name()))
	http.ServeContent(w, req, s.Name(), time.Time{}, rd)
	log.Printf("stream %s range=%q done in %s", req.PathValue("id"), req.Header.Get("Range"), time.Since(t0).Round(time.Millisecond))
}

func (r *relay) handleStatus(w http.ResponseWriter, req *http.Request) {
	s := r.get(req.PathValue("id"))
	if s == nil {
		http.NotFound(w, req)
		return
	}
	writeJSON(w, s.Status())
}

func contentType(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mkv":
		return "video/x-matroska"
	case ".webm":
		return "video/webm"
	}
	return "application/octet-stream"
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		fmt.Fprintln(os.Stderr, err)
	}
}

// coalesce turns a per-piece done list into byte ranges for the status page.
func coalesce(done []bool, pieceLen, size int64) [][2]int64 {
	var out [][2]int64
	for i := 0; i < len(done); i++ {
		if !done[i] {
			continue
		}
		j := i
		for j+1 < len(done) && done[j+1] {
			j++
		}
		end := min(int64(j+1)*pieceLen, size)
		out = append(out, [2]int64{int64(i) * pieceLen, end})
		i = j
	}
	return out
}
