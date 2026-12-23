package convert

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
	"github.com/lumavault/lumavault/services/downloader/internal/gpu"
)

// ErrMisaligned marks a copy whose fragments do not start on the original's, so players could not
// switch between the two.
var ErrMisaligned = errors.New("copy does not line up with its original")

// ErrNeedsGPU marks HEVC copies on a machine whose GPU cannot make them. Without one an encode would
// take most of a day, so they wait for a working GPU instead.
var ErrNeedsGPU = errors.New("no working GPU to make HEVC copies with")

// ToneMap is how a copy maps the original's dynamic range.
type ToneMap int

const (
	ToneMapNone ToneMap = iota
	ToneMapPQ
	ToneMapHLG
)

// Copy is one copy to make, as the API plans it. Rates are in bits per second.
type Copy struct {
	Width, Height int
	// HEVC is set for a 10-bit HEVC copy, which keeps the original's dynamic range. Any other is
	// H.264 in standard range.
	HEVC bool
	// AverageBitrate is the rate to aim at, and MaxBitrate the most any 2 seconds may use.
	AverageBitrate, MaxBitrate int64
	ToneMap                    ToneMap
}

// WithGPU lets c encode copies with the GPU features that work, and returns c. When a GPU encode
// fails, c tries those features again and logs to log what broke.
func (c *Converter) WithGPU(works gpu.Support, log *slog.Logger) *Converter {
	c.gpu, c.log = works, log
	return c
}

// Copies makes copies of one converted video in one codec, a chunk at a time. It is not safe for
// concurrent use.
type Copies struct {
	// Paths are the copies' files, in the order the copies were given. They are whole once Done.
	Paths []string

	c        *Converter
	video    string
	original fragmented
	// matrix is the original's colour matrix when its tag is missing and ffmpeg would guess wrong.
	matrix string
	copies []Copy
	gpu    gpu.Support
	out    []copyOutput
	// next is the original's fragment the next chunk starts at.
	next int
	// took is how long the chunks made so far took to encode.
	took        time.Duration
	startedOver bool
}

// CopyStats is how the encode of one video's copies is going.
type CopyStats struct {
	// Done is how much of the film's Length is encoded, and Took how long that took, without the
	// waits for the slot.
	Done, Length, Took time.Duration
	// Encoder is ffmpeg's name for the encoder in use.
	Encoder string
	// StartedOver is set once the copies started over on the CPU.
	StartedOver bool
	// Peaks is the highest rate of each copy so far over any cap window, in bits per second.
	Peaks []int64
}

// Stats reads how far the copies are.
func (j *Copies) Stats() CopyStats {
	all := j.original.fragments
	at := func(ticks int64) time.Duration {
		return time.Duration(float64(ticks-all[0].showStart()) / float64(j.original.timescale) * float64(time.Second))
	}
	s := CopyStats{Length: at(j.showEnd(len(all) - 1)), Took: j.took, Encoder: j.encoder(), StartedOver: j.startedOver}
	if j.next > 0 {
		s.Done = at(j.showEnd(j.next - 1))
	}
	for i := range j.out {
		s.Peaks = append(s.Peaks, j.out[i].peak/constants.CopyCapSeconds)
	}
	return s
}

func (j *Copies) encoder() string {
	switch {
	case j.hevc():
		return constants.QuickSyncHEVCEncoder
	case j.gpu.QuickSyncH264:
		return constants.QuickSyncH264Encoder
	}
	return constants.CopySoftwareEncoder
}

func (j *Copies) hevc() bool {
	return j.copies[0].HEVC
}

// quickSync reports whether the copies are encoded on the GPU.
func (j *Copies) quickSync() bool {
	return j.hevc() || j.gpu.QuickSyncH264
}

// CopyFileName is the name StartCopies gives copy k's file.
func CopyFileName(k Copy) string {
	if k.HEVC {
		return fmt.Sprintf("copy.hevc.%dx%d%s", k.Width, k.Height, constants.ConvertedExt)
	}
	return fmt.Sprintf("copy.%dx%d%s", k.Width, k.Height, constants.ConvertedExt)
}

// StartCopies reads the layout of video, a converted file's video piece, and prepares its copies
// in dir. copies holds at least one, the largest first, all in one codec, and all share one
// tone-map, since they share one original. It encodes nothing yet, and returns ErrNeedsGPU for HEVC
// copies the GPU cannot make.
func (c *Converter) StartCopies(ctx context.Context, video, dir string, copies []Copy) (*Copies, error) {
	works := c.gpuSupport()
	if copies[0].HEVC && !works.QuickSyncHEVC {
		return nil, ErrNeedsGPU
	}
	f, err := os.Open(video)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	original, err := readFragments(f, info.Size())
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", video, err)
	}
	for i := 1; i < len(original.fragments); i++ {
		if original.fragments[i].showStart() <= original.fragments[i-1].showStart() {
			return nil, fmt.Errorf("read %s: %w: fragment %d starts no later than the one before", video, errBadFMP4, i)
		}
	}
	if err := os.MkdirAll(dir, constants.JobDirPerm); err != nil {
		return nil, err
	}
	j := &Copies{c: c, video: video, original: original, copies: copies, gpu: works}
	for _, k := range copies {
		j.Paths = append(j.Paths, filepath.Join(dir, CopyFileName(k)))
	}
	if j.matrix, err = j.missingMatrix(ctx); err != nil {
		return nil, err
	}
	j.restart()
	return j, nil
}

// restart forgets every chunk made so far.
func (j *Copies) restart() {
	j.next, j.took = 0, 0
	j.out = make([]copyOutput, len(j.copies))
}

// Done reports whether every chunk is made.
func (j *Copies) Done() bool {
	return j.next == len(j.original.fragments)
}

// EncodeNext waits for the heavy lane's slot at ctx's priority, encodes the next chunk of every
// copy in one ffmpeg run and adds it to their files. After an error the same chunk can be tried
// again. When the GPU turns out to have stopped working, or breaks a copy's rate cap, H.264 copies
// start over on the CPU, since one file cannot mix two encoders. HEVC copies then end with
// ErrNeedsGPU or the broken cap.
func (j *Copies) EncodeNext(ctx context.Context) error {
	if j.Done() {
		return nil
	}
	if err := j.c.heavy.acquire(ctx); err != nil {
		return err
	}
	defer j.c.heavy.release()
	EnterStage(ctx, StageEncoding)
	started := time.Now()
	end := j.chunkEnd()
	err := j.encodeChunk(ctx, end)
	if err == nil {
		j.next = end
		j.took += time.Since(started)
		return nil
	}
	if errors.Is(err, errOverCap) && !j.hevc() {
		j.c.log.Warn("the GPU cannot keep this video's copies under their rate caps, starting them over on the CPU", "error", err)
		j.gpu.QuickSyncH264 = false
		j.startedOver = true
		j.restart()
		return nil
	}
	if ctx.Err() == nil && j.hevc() && !errors.Is(err, errOverCap) {
		if works := j.c.recheckGPU(ctx); !works.QuickSyncHEVC {
			return fmt.Errorf("%w: %w", ErrNeedsGPU, err)
		}
		return err
	}
	if ctx.Err() == nil && j.usesGPU() {
		if works := j.c.recheckGPU(ctx); (j.gpu.QuickSyncH264 && !works.QuickSyncH264) || (j.toneMapsOnGPU() && !works.Libplacebo) {
			// A video whose copies broke their cap on Quick Sync never goes back to it.
			works.QuickSyncH264 = works.QuickSyncH264 && j.gpu.QuickSyncH264
			j.gpu = works
			j.startedOver = true
			j.restart()
			return nil
		}
	}
	return err
}

func (j *Copies) toneMapsOnGPU() bool {
	return j.gpu.Libplacebo && j.copies[0].ToneMap != ToneMapNone
}

func (j *Copies) usesGPU() bool {
	return j.gpu.QuickSyncH264 || j.toneMapsOnGPU()
}

func (c *Converter) gpuSupport() gpu.Support {
	c.gpuMu.Lock()
	defer c.gpuMu.Unlock()
	return c.gpu
}

// recheckGPU tries the GPU again and drops the features that stopped working until a restart.
func (c *Converter) recheckGPU(ctx context.Context) gpu.Support {
	works := gpu.Probe(ctx, c.log)
	c.gpuMu.Lock()
	defer c.gpuMu.Unlock()
	if ctx.Err() != nil {
		return c.gpu
	}
	c.gpu.QuickSyncH264 = c.gpu.QuickSyncH264 && works.QuickSyncH264
	c.gpu.QuickSyncHEVC = c.gpu.QuickSyncHEVC && works.QuickSyncHEVC
	c.gpu.Libplacebo = c.gpu.Libplacebo && works.Libplacebo
	return c.gpu
}

// chunkEnd is the fragment after the next chunk: the first one that starts a full chunk length
// after it, or the end of the film.
func (j *Copies) chunkEnd() int {
	all := j.original.fragments
	length := int64(j.c.limits.copyChunk.Seconds() * float64(j.original.timescale))
	for i := j.next + 1; i < len(all); i++ {
		if all[i].showStart()-all[j.next].showStart() >= length {
			return i
		}
	}
	return len(all)
}

// showEnd is when fragment i of the original stops being shown.
func (j *Copies) showEnd(i int) int64 {
	if i+1 < len(j.original.fragments) {
		return j.original.fragments[i+1].showStart()
	}
	f := j.original.fragments[i]
	return f.showStart() + f.duration()
}

// encodeChunk encodes the original's fragments from next up to end and adds them to every copy.
func (j *Copies) encodeChunk(ctx context.Context, end int) error {
	chunks := make([]string, len(j.copies))
	for i, path := range j.Paths {
		chunks[i] = strings.TrimSuffix(path, constants.ConvertedExt) + ".chunk" + constants.ConvertedExt
		defer os.Remove(chunks[i])
	}
	length := j.showEnd(end-1) - j.original.fragments[j.next].showStart()
	w := watch{
		duration:   time.Duration(float64(length) / float64(j.original.timescale) * float64(time.Second)),
		sizeOf:     chunks[0],
		background: true,
	}
	if err := runFFmpeg(ctx, j.c.limits, w, j.args(end, chunks)); err != nil {
		return fmt.Errorf("encode copies: %w", err)
	}
	// Every copy is checked and written before any counts as done, so a retry redoes them all.
	done := make([]copyOutput, len(j.copies))
	for i := range j.copies {
		var err error
		if done[i], err = j.join(i, chunks[i], end); err != nil {
			return fmt.Errorf("join %s: %w", filepath.Base(j.Paths[i]), err)
		}
		// Quick Sync plans its bits from one frame rate per chunk, so a video whose frame rate
		// changes can get far too many. x264 goes by the real frame times.
		if j.quickSync() && done[i].overCap(j.copies[i]) {
			return fmt.Errorf("%w: %s peaks at %d bits per second, over %d", errOverCap, filepath.Base(j.Paths[i]), done[i].peak/constants.CopyCapSeconds, j.copies[i].MaxBitrate)
		}
	}
	j.out = done
	return nil
}

// join adds the chunk file to copy i, on the times of the original's fragments from next to end.
func (j *Copies) join(i int, chunk string, end int) (copyOutput, error) {
	out := j.out[i]
	src, err := os.Open(chunk)
	if err != nil {
		return out, err
	}
	defer src.Close()
	info, err := src.Stat()
	if err != nil {
		return out, err
	}
	made, err := readFragments(src, info.Size())
	if err != nil {
		return out, err
	}
	want := j.original.fragments[j.next:end]
	if len(made.fragments) != len(want) || made.timescale != j.original.timescale {
		return out, fmt.Errorf("%w: %d fragments, want %d", ErrMisaligned, len(made.fragments), len(want))
	}
	if out.init != nil && !bytes.Equal(out.init, made.init) {
		return out, fmt.Errorf("%w: the encoder's header changed between chunks", ErrMisaligned)
	}

	dst, err := os.OpenFile(j.Paths[i], os.O_CREATE|os.O_WRONLY, constants.CopyFilePerm)
	if err != nil {
		return out, err
	}
	defer dst.Close()
	// Drops what a failed try of this chunk may have left.
	if err := dst.Truncate(out.size); err != nil {
		return out, err
	}
	if _, err := dst.Seek(out.size, 0); err != nil {
		return out, err
	}
	if out.init == nil {
		out.init = made.init
		if _, err := dst.Write(made.init); err != nil {
			return out, err
		}
	}
	// ffmpeg may move a chunk's times as a whole to fit the encoder's reordering, and Quick Sync
	// rounds each one to its own clock when the original's is finer.
	moved := want[0].showStart() - made.fragments[0].showStart()
	rounding := j.original.timescale / constants.QuickSyncTimescale
	for n, f := range made.fragments {
		shift := want[n].showStart() - f.showStart()
		if off := shift - moved; off < -rounding || off > rounding {
			return out, fmt.Errorf("%w: fragment %d is %d ticks off", ErrMisaligned, j.next+n, off)
		}
		f = retime(f, want[n], shift, j.showEnd(j.next+n))
		if err := writeFragment(dst, src, f, uint32(j.next+n+1)); err != nil {
			return out, err
		}
		out.spend(f, j.copies[i], j.original.timescale)
	}
	if out.size, err = dst.Seek(0, 1); err != nil {
		return out, err
	}
	return out, dst.Close()
}
