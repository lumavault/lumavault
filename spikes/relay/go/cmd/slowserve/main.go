// Command slowserve serves a folder over HTTP with byte ranges, with an
// optional bandwidth cap and a stall switch, to test relays against slow or
// stuck sources. It also serves the local MKV test file.
package main

import (
	"flag"
	"log"
	"net/http"
	"sync/atomic"
	"time"
)

var (
	rate    = flag.Int64("rate", 0, "total bytes per second across all responses, 0 for none")
	stalled atomic.Bool
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8799", "listen address")
	dir := flag.String("dir", ".", "folder to serve")
	flag.Parse()

	files := http.FileServer(http.Dir(*dir))
	mux := http.NewServeMux()
	// GET /stall and /resume flip a switch that freezes every response body.
	mux.HandleFunc("GET /stall", func(w http.ResponseWriter, _ *http.Request) { stalled.Store(true); w.Write([]byte("stalled\n")) })
	mux.HandleFunc("GET /resume", func(w http.ResponseWriter, _ *http.Request) { stalled.Store(false); w.Write([]byte("resumed\n")) })
	mux.Handle("GET /", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		log.Printf("%s range=%q", r.URL.Path, r.Header.Get("Range"))
		files.ServeHTTP(&slowWriter{ResponseWriter: w}, r)
	}))
	log.Printf("slowserve %s on http://%s (rate %d B/s)", *dir, *addr, *rate)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

// budget is a shared token bucket refilled every 100 ms.
var budget atomic.Int64

func init() {
	go func() {
		for range time.Tick(100 * time.Millisecond) {
			if *rate > 0 {
				budget.Store(*rate / 10)
			}
		}
	}()
}

type slowWriter struct{ http.ResponseWriter }

func (s *slowWriter) Write(p []byte) (int, error) {
	written := 0
	for written < len(p) {
		for stalled.Load() {
			time.Sleep(100 * time.Millisecond)
		}
		n := len(p) - written
		if *rate > 0 {
			n = min(n, 16<<10)
			for {
				b := budget.Load()
				if b >= int64(n) && budget.CompareAndSwap(b, b-int64(n)) {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
		}
		m, err := s.ResponseWriter.Write(p[written : written+n])
		written += m
		if err != nil {
			return written, err
		}
	}
	return written, nil
}
