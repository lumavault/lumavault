package tempdisk

import (
	"io/fs"
	"path/filepath"
	"syscall"
)

// Stat_t counts allocated blocks in these units on Linux and macOS alike.
const statBlockBytes = 512

// statfs reads the size and the space unprivileged writers may still use on dir's filesystem.
func statfs(dir string) (Usage, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return Usage{}, err
	}
	bsize := uint64(st.Bsize)
	return Usage{Total: st.Blocks * bsize, Free: st.Bavail * bsize}, nil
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
			n += uint64(st.Blocks) * statBlockBytes
		}
		return nil
	})
	return n
}
