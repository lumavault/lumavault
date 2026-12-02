package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// HTTP sources are fetched as 1 MiB pieces with Range requests into a sparse
// temp file, so a seek far ahead only waits for the pieces it needs.
const (
	httpPieceLen = 1 << 20
	httpWorkers  = 4
	httpAhead    = 16 // pieces past each reader position that jump the queue
)

type httpSource struct {
	url, name, file, dir string
	size                 int64
	f                    *os.File
	limiter              *rate.Limiter
	ctx                  context.Context
	cancel               context.CancelFunc

	mu       sync.Mutex
	cond     *sync.Cond
	done     []bool
	inFlight map[int]context.CancelFunc
	readers  map[*httpReader]int64
	blocked  map[int]int // piece index to number of readers blocked on it
	got      int64
	start    time.Time
	lastErr  error
}

func openHTTP(ctx context.Context, url, dir string, limit int64) (source, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	req.Header.Set("Range", "bytes=0-0")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	res.Body.Close()
	if res.StatusCode != http.StatusPartialContent {
		return nil, fmt.Errorf("source does not support ranges: %s", res.Status)
	}
	cr := res.Header.Get("Content-Range")
	size, err := strconv.ParseInt(cr[strings.LastIndex(cr, "/")+1:], 10, 64)
	if err != nil {
		return nil, fmt.Errorf("bad Content-Range %q", cr)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	name := path.Base(res.Request.URL.Path)
	file := filepath.Join(dir, name)
	f, err := os.Create(file)
	if err != nil {
		return nil, err
	}
	if err := f.Truncate(size); err != nil {
		return nil, err
	}
	n := int((size + httpPieceLen - 1) / httpPieceLen)
	bg, cancel := context.WithCancel(context.Background())
	s := &httpSource{
		url: url, name: name, file: file, dir: dir, size: size, f: f,
		ctx: bg, cancel: cancel,
		done: make([]bool, n), inFlight: map[int]context.CancelFunc{}, blocked: map[int]int{},
		readers: map[*httpReader]int64{}, start: time.Now(),
	}
	if limit > 0 {
		s.limiter = rate.NewLimiter(rate.Limit(limit), 256<<10)
	}
	s.cond = sync.NewCond(&s.mu)
	for range httpWorkers {
		go s.worker()
	}
	return s, nil
}

func (s *httpSource) Name() string { return s.name }
func (s *httpSource) Size() int64  { return s.size }

// next picks the piece to fetch. A piece a reader is blocked on comes first,
// and while any reader is blocked nothing else starts, so the player gets all
// the bandwidth. Then pieces just ahead of each reader, then the rest in order.
// It returns -2 when the worker should wait and -1 when nothing is left.
func (s *httpSource) next() int {
	for i := range s.blocked {
		if _, busy := s.inFlight[i]; !busy {
			return i
		}
	}
	if len(s.blocked) > 0 {
		return -2
	}
	for _, pos := range s.readers {
		p := int(pos / httpPieceLen)
		for i := p; i < min(p+httpAhead, len(s.done)); i++ {
			if _, busy := s.inFlight[i]; !s.done[i] && !busy {
				return i
			}
		}
	}
	left := -1
	for i := range s.done {
		if !s.done[i] {
			if _, busy := s.inFlight[i]; !busy {
				return i
			}
			left = -2
		}
	}
	return left
}

// block records that a reader waits on piece i and cancels other fetches so
// their bandwidth goes to it. Called with mu held.
func (s *httpSource) block(i int) {
	s.blocked[i]++
	for j, cancel := range s.inFlight {
		if s.blocked[j] == 0 {
			cancel()
		}
	}
	s.cond.Broadcast()
}

func (s *httpSource) unblock(i int) {
	if s.blocked[i]--; s.blocked[i] <= 0 {
		delete(s.blocked, i)
	}
	s.cond.Broadcast()
}

func (s *httpSource) worker() {
	for {
		s.mu.Lock()
		i := s.next()
		for i == -2 && s.ctx.Err() == nil {
			s.cond.Wait()
			i = s.next()
		}
		if i < 0 {
			s.mu.Unlock()
			return
		}
		ctx, cancel := context.WithCancel(s.ctx)
		s.inFlight[i] = cancel
		s.mu.Unlock()

		err := s.fetch(ctx, i)
		cancel()

		s.mu.Lock()
		delete(s.inFlight, i)
		if err == nil {
			s.done[i] = true
			s.got += min(httpPieceLen, s.size-int64(i)*httpPieceLen)
		} else {
			s.lastErr = err
		}
		s.cond.Broadcast()
		s.mu.Unlock()
		if err != nil {
			if s.ctx.Err() != nil {
				return
			}
			if ctx.Err() != nil {
				continue // preempted for a blocked reader
			}
			log.Printf("piece %d: %v (retrying)", i, err)
			time.Sleep(time.Second)
		}
	}
}

func (s *httpSource) fetch(ctx context.Context, i int) error {
	off := int64(i) * httpPieceLen
	end := min(off+httpPieceLen, s.size) - 1
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.url, nil)
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", off, end))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusPartialContent {
		return fmt.Errorf("status %s", res.Status)
	}
	buf := make([]byte, end-off+1)
	n := 0
	for n < len(buf) {
		chunk := min(len(buf)-n, 64<<10)
		if s.limiter != nil {
			if err := s.limiter.WaitN(ctx, chunk); err != nil {
				return err
			}
		}
		m, err := io.ReadFull(res.Body, buf[n:n+chunk])
		n += m
		if err != nil {
			return err
		}
	}
	_, err = s.f.WriteAt(buf, off)
	return err
}

func (s *httpSource) NewReader(ctx context.Context) io.ReadSeekCloser {
	r := &httpReader{s: s, ctx: ctx}
	s.mu.Lock()
	s.readers[r] = 0
	s.mu.Unlock()
	// Wake readers blocked in Read when the request goes away.
	stop := context.AfterFunc(ctx, func() {
		s.mu.Lock()
		s.cond.Broadcast()
		s.mu.Unlock()
	})
	r.stop = stop
	return r
}

func (s *httpSource) Status() status {
	s.mu.Lock()
	defer s.mu.Unlock()
	var rateBps int64
	if el := time.Since(s.start).Seconds(); el > 0 {
		rateBps = int64(float64(s.got) / el)
	}
	return status{
		Kind: "http", Name: s.name, Size: s.size, Downloaded: s.got, RateBps: rateBps,
		Have: coalesce(s.done, httpPieceLen, s.size), Dir: s.dir,
	}
}

func (s *httpSource) Close() {
	s.cancel()
	s.mu.Lock()
	s.cond.Broadcast()
	s.mu.Unlock()
	s.f.Close()
	os.RemoveAll(s.dir)
}

type httpReader struct {
	s    *httpSource
	ctx  context.Context
	pos  int64
	stop func() bool
}

func (r *httpReader) Read(p []byte) (int, error) {
	s := r.s
	if r.pos >= s.size {
		return 0, io.EOF
	}
	i := int(r.pos / httpPieceLen)
	s.mu.Lock()
	s.readers[r] = r.pos
	if !s.done[i] {
		s.block(i)
		for !s.done[i] && r.ctx.Err() == nil {
			s.cond.Wait()
		}
		s.unblock(i)
		if r.ctx.Err() != nil {
			s.mu.Unlock()
			return 0, r.ctx.Err()
		}
	}
	s.mu.Unlock()
	// Read no further than the end of this piece, since the next may be missing.
	pieceEnd := min(int64(i+1)*httpPieceLen, s.size)
	n := int(min(int64(len(p)), pieceEnd-r.pos))
	n, err := s.f.ReadAt(p[:n], r.pos)
	r.pos += int64(n)
	if errors.Is(err, io.EOF) && r.pos < s.size {
		err = nil
	}
	return n, err
}

func (r *httpReader) Seek(off int64, whence int) (int64, error) {
	switch whence {
	case io.SeekStart:
		r.pos = off
	case io.SeekCurrent:
		r.pos += off
	case io.SeekEnd:
		r.pos = r.s.size + off
	}
	r.s.mu.Lock()
	r.s.readers[r] = r.pos
	r.s.mu.Unlock()
	return r.pos, nil
}

func (r *httpReader) Close() error {
	r.stop()
	r.s.mu.Lock()
	delete(r.s.readers, r)
	r.s.mu.Unlock()
	return nil
}
