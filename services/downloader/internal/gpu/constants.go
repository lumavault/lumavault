package gpu

import (
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Each check takes about a second on a working GPU. The cap is for a driver that hangs.
const checkTimeout = 20 * time.Second

// Generated test clips, one second each: an ordinary 8-bit one, and a 10-bit HDR one.
const (
	clipSDR = "testsrc2=s=1280x720:r=24:d=1,format=nv12"
	clipHDR = "testsrc2=s=1280x720:r=24:d=1,format=p010le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc"
)

// ffmpeg arguments for each check. They use the options the quality copies need, since a GPU can
// accept an encoder but refuse one of its options.
var (
	quickSyncH264Args = []string{
		"-f", "lavfi", "-i", clipSDR,
		"-c:v", constants.QuickSyncH264Encoder, "-preset", constants.QuickSyncH264Preset, "-bf", constants.CopyBFrames, "-profile:v", "high",
		"-b:v", "3M", "-maxrate", "4500k", "-bufsize", "9M",
	}
	quickSyncHEVCArgs = []string{
		"-f", "lavfi", "-i", clipHDR,
		"-c:v", constants.QuickSyncHEVCEncoder, "-preset", constants.QuickSyncHEVCPreset, "-bf", constants.CopyBFrames, "-profile:v", "main10",
		"-b:v", "20M", "-maxrate", "30M", "-bufsize", "60M",
	}
	libplaceboArgs = []string{
		"-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk",
		"-f", "lavfi", "-i", clipHDR,
		"-vf", "libplacebo=" + constants.LibplaceboToneMap + ":format=yuv420p",
	}
)
