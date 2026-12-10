package fetch

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"testing"
	"time"

	cinemav1 "github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1"
)

type fakeSpace struct {
	reserved []uint64
	detached int
	released int
}

func (f *fakeSpace) DetachSource() func() {
	f.detached++
	return func() { f.released++ }
}

func (f *fakeSpace) Reserve(_ context.Context, n uint64) error {
	f.reserved = append(f.reserved, n)
	return nil
}

func httpsTask(link string, size uint64) *cinemav1.DownloadTask {
	t := &cinemav1.DownloadTask{JobId: "job", Location: &cinemav1.DownloadLocation{
		Location: &cinemav1.DownloadLocation_HttpsUrl{HttpsUrl: link},
	}}
	if size > 0 {
		t.SizeBytes = &size
	}
	return t
}

// progressFunc is a Reporter that passes progress to a function and ignores file choices.
type progressFunc func(downloaded, total uint64)

func (f progressFunc) Progress(downloaded, total uint64)    { f(downloaded, total) }
func (progressFunc) FileChosen(*cinemav1.TorrentFileChoice) {}
func (progressFunc) Swarm(func() *cinemav1.TorrentSwarm)    {}

var noProgress = progressFunc(func(uint64, uint64) {})

// choiceRecorder is a Reporter that keeps every file choice.
type choiceRecorder struct{ choices []*cinemav1.TorrentFileChoice }

func (*choiceRecorder) Progress(uint64, uint64)             {}
func (*choiceRecorder) Swarm(func() *cinemav1.TorrentSwarm) {}
func (c *choiceRecorder) FileChosen(choice *cinemav1.TorrentFileChoice) {
	c.choices = append(c.choices, choice)
}

func TestHTTPSFetchesAndReservesFirst(t *testing.T) {
	data := bytes.Repeat([]byte("abc"), 1000)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeContent(w, r, "movie.mkv", time.Time{}, bytes.NewReader(data))
	}))
	defer srv.Close()

	space := &fakeSpace{}
	dir := t.TempDir()
	path, err := HTTPS{Client: srv.Client()}.Fetch(context.Background(), httpsTask(srv.URL+"/films/movie.mkv?sig=1", 0), dir, space, noProgress)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(path)
	if !bytes.Equal(got, data) || path != dir+"/movie.mkv" {
		t.Errorf("wrote %d bytes to %s", len(got), path)
	}
	if len(space.reserved) != 1 || space.reserved[0] != uint64(len(data)) {
		t.Errorf("reserved %v, want the HEAD size once", space.reserved)
	}
}

func TestHTTPSRefusals(t *testing.T) {
	big := bytes.Repeat([]byte("x"), 100)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/nosize":
			w.(http.Flusher).Flush()
			_, _ = w.Write(big)
		case "/liar":
			if r.Method == http.MethodHead {
				w.Header().Set("Content-Length", "10")
				return
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(big)))
			_, _ = w.Write(big)
		case "/stall":
			w.Header().Set("Content-Length", "100")
			if r.Method == http.MethodGet {
				w.(http.Flusher).Flush()
				<-r.Context().Done()
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	f := HTTPS{Client: srv.Client(), StallTimeout: 100 * time.Millisecond}
	plain, _ := url.Parse(srv.URL)
	plain.Scheme = "http"

	cases := map[string]struct {
		task *cinemav1.DownloadTask
		want error
	}{
		"unknown size":    {task: httpsTask(srv.URL+"/nosize", 0)},
		"more than said":  {task: httpsTask(srv.URL+"/liar", 0), want: errTooManyBytes},
		"hint too small":  {task: httpsTask(srv.URL+"/nosize", 10), want: errTooManyBytes},
		"stalled":         {task: httpsTask(srv.URL+"/stall", 0), want: errStalled},
		"not found":       {task: httpsTask(srv.URL+"/missing", 5)},
		"plain http link": {task: httpsTask(plain.String()+"/nosize", 5)},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := f.Fetch(context.Background(), c.task, t.TempDir(), &fakeSpace{}, noProgress)
			if err == nil {
				t.Fatal("fetch succeeded")
			}
			if c.want != nil && !errors.Is(err, c.want) {
				t.Errorf("err = %v, want %v", err, c.want)
			}
		})
	}
}

func TestSourceName(t *testing.T) {
	for raw, want := range map[string]string{
		"https://a.example/x/Movie%20(2020).mkv": "Movie (2020).mkv",
		"https://a.example/":                     "video",
		"https://a.example":                      "video",
		"https://a.example/a/..":                 "video",
	} {
		u, _ := url.Parse(raw)
		if got := sourceName(u); got != want {
			t.Errorf("sourceName(%s) = %q, want %q", raw, got, want)
		}
	}
}
