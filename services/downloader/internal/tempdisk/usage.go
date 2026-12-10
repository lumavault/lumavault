package tempdisk

import (
	"io/fs"
	"path/filepath"
	"syscall"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// statfs reads the size and free space of dir's filesystem as an unprivileged writer sees
// them, leaving out the blocks only root may use, so a file under Total can really fit.
func statfs(dir string) (Usage, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return Usage{}, err
	}
	bsize := uint64(st.Bsize)
	return Usage{Total: (st.Blocks - st.Bfree + st.Bavail) * bsize, Free: st.Bavail * bsize}, nil
}

// allocated sums the disk blocks files under dir take, skipping the folder skip. It counts
// blocks rather than lengths, since torrent files are sparse until their pieces arrive. Files
// that vanish mid-walk are left out.
func allocated(dir, skip string) uint64 {
	if dir == "" {
		return 0
	}
	var n uint64
	_ = filepath.WalkDir(dir, func(path string, e fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if e.IsDir() {
			if skip != "" && path == skip {
				return filepath.SkipDir
			}
			return nil
		}
		if !e.Type().IsRegular() {
			return nil
		}
		info, err := e.Info()
		if err != nil {
			return nil
		}
		if st, ok := info.Sys().(*syscall.Stat_t); ok {
			n += uint64(st.Blocks) * constants.StatBlockBytes
		}
		return nil
	})
	return n
}
