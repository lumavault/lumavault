// Package constants holds the downloader's fixed rules and wire names.
package constants

import "time"

// Chunk sizing bounds. These must match sdk/web, the Swift SDK, and
// sdk/testdata/chunk-vectors.json, or identical files stop sharing chunks across clients.
const (
	MinChunkSizeBytes = 4 * 1024 * 1024
	MaxChunkSizeBytes = 64 * 1024 * 1024
	TargetMaxChunks   = 256
)

// Gateway data plane and credentials. Storage Tickets go in the Authorization header.
const (
	ChunksPath          = "v1/chunks/"
	AuthorizationHeader = "Authorization"
	BearerPrefix        = "Bearer "
	// MIME type for stored files whose extension says nothing more specific.
	FallbackMimeType = "application/octet-stream"
	// Longest Gateway error body kept in an error message.
	MaxErrorBodyBytes = 1024
)

// Chunk uploads in flight at once for one job, the same as the web SDK default.
const UploadConcurrency = 4

// RPCTimeout bounds each API call, so a hung API cannot stall a job's lease renewal forever.
const RPCTimeout = 30 * time.Second

// Permissions for per-job temp folders, which only the downloader reads.
const JobDirPerm = 0o700

// Path under the API URL where apps/api serves Connect RPCs.
const RPCPrefix = "/api/rpc"

// Header that carries the API key on every API call.
const APIKeyHeader = "x-api-key"

// ConversionRuleVersion names the conversion rule files are made with, reported at finish. The
// API downloads files made by an older rule again, so bump it, and CONVERSION_RULE_VERSION in
// apps/api/src/services/cinema-sources/constants.ts, whenever the rule changes what is stored.
const ConversionRuleVersion = 1

// Temp disk. A job reserves this many times its source size, since the source, its HLS pieces,
// and room for one extra copy sit on disk together until conversion ends.
const ConversionSpaceFactor = 3

// How often a job waiting for scratch space checks the disk again, so space freed outside
// the downloader wakes it.
const ScratchRecheckInterval = 30 * time.Second

// File sizes on disk are counted in blocks of this many bytes on Linux and macOS alike.
const StatBlockBytes = 512

// Names inside a job's temp folder. The source goes in its own subfolder so its name never
// clashes with the converted file.
const (
	SourceDirName = "source"
	// Holds one folder per open torrent, shared by every job using it. Job folders are named
	// by job ID, a UUID, so they never clash with it.
	TorrentsDirName = "torrents"
	// Used when a link's path gives no usable file name.
	DefaultSourceName = "video"
	ConvertedExt      = ".mp4"
	// Longest file name the API takes, MAX_FILENAME_LENGTH in apps/api/src/lib/constants.ts.
	MaxFilenameLength = 255
)

// HTTPS fetching.
const (
	// Redirects followed before a link is given up on, the same limit as net/http.
	MaxRedirects        = 10
	DialTimeout         = 30 * time.Second
	TLSHandshakeTimeout = 30 * time.Second
	ResponseTimeout     = 60 * time.Second
	// A download that receives no bytes for this long fails, so a stalled server cannot hold
	// a job forever while its lease keeps renewing.
	StallTimeout = 2 * time.Minute
	HTTPSScheme  = "https"
)

// Address ranges no link may reach unless the allow-list names them, the same as the API's
// add-on client in apps/api/src/lib/addons/constants.ts.
var BlockedIPv4Subnets = []string{
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"172.16.0.0/12",
	"192.0.0.0/24",
	"192.0.2.0/24",
	"192.168.0.0/16",
	"198.18.0.0/15",
	"198.51.100.0/24",
	"203.0.113.0/24",
	"224.0.0.0/4",
	"240.0.0.0/4",
}

// IPv6 is allowed only inside global unicast space, which leaves out unspecified, loopback,
// unique-local, link-local, multicast, and IPv4-mapped forms.
const GlobalIPv6Subnet = "2000::/3"

// Carve-outs inside global unicast: IETF protocol space, documentation, 6to4, and the newer
// documentation block.
var BlockedGlobalIPv6Subnets = []string{
	"2001::/23",
	"2001:db8::/32",
	"2002::/16",
	"3fff::/20",
}

// Conversion rule, ported from apps/cinema/ingest/src/constants.ts. A test keeps them equal.
var (
	// Video codecs current browsers play from MP4 without re-encoding.
	BrowserVideoCodecs = []string{"h264", "hevc", "av1"}
	// 10-bit H.264 decodes in almost no browser, so only these pixel formats are copied as-is.
	BrowserH264PixelFormats = []string{"yuv420p", "yuvj420p"}
	// Audio codecs copied as-is into an HLS audio piece with no fallback. MP3 and anything the
	// surround rule below does not keep become AAC.
	HLSAudioCopyCodecs = []string{"aac"}
)

// Surround rule for HLS audio pieces. The downloader alone keeps surround and Atmos, so these
// are not pinned to the ingest tool. Each track kept as Dolby audio also gets an AAC fallback
// for players that cannot decode it.
var (
	// Copied as-is, Atmos included.
	HLSSurroundCopyCodecs = []string{"eac3", "ac3"}
	// Lossless and DTS surround, which Apple players do not decode, become E-AC-3. ffprobe names
	// DTS-HD as dts too.
	HLSSurroundEncodeCodecs = []string{"truehd", "dts"}
)

// Settings for surround audio re-encoded to E-AC-3.
const (
	// A TrueHD track is dropped when its language already has a non-commentary copied surround
	// track of at least this many channels, the 5.1 it would become.
	TrueHDCodec                = "truehd"
	TrueHDCompanionMinChannels = 6
	// Codec name ffprobe gives the E-AC-3 encoder's output.
	EncodedSurroundCodec = "eac3"
	EAC3Bitrate          = "640k"
	EAC3MaxChannels      = 6
)

// Subtitle rule, ported from apps/cinema/ingest/src/constants.ts. A test keeps them equal.
var (
	// Subtitle codecs ffmpeg can turn into WebVTT. Picture formats need OCR instead.
	TextSubtitleCodecs = []string{"subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text"}
	// Loose subtitle files kept with a video.
	SubtitleExtensions = []string{".srt", ".ass", ".ssa", ".vtt"}
)

// Picture subtitles read as text with OCR, kept apart from TextSubtitleCodecs, which a test pins
// to the ingest tool: DVD and Blu-ray pictures. OCR runs for English tracks alone, since the
// image ships only Tesseract's English data, and only when no full English text track exists.
var OCRSubtitleCodecs = []string{DVDSubtitleCodec, PGSSubtitleCodec}

const (
	DVDSubtitleCodec  = "dvd_subtitle"
	PGSSubtitleCodec  = "hdmv_pgs_subtitle"
	OCRLanguage       = "en"
	TesseractLanguage = "eng"
	// Each OCR track gets this long. One that runs over is left out, and the job carries on.
	OCRTrackTimeout  = 15 * time.Minute
	MKVExtractBinary = "mkvextract"
	SubtileOCRBinary = "subtile-ocr"
)

// Subtitles. Tracks are written as WebVTT, the only format the Cinema player and API take.
const (
	VTTExt      = ".vtt"
	VTTMimeType = "text/vtt"
	// Holds a job's extracted WebVTT tracks until they are attached to its media file.
	SubtitlesDirName = "subtitles"
	// Loose subtitle files a torrent ships with its video are linked under the source folder
	// here, one numbered folder each, so two files with the same name never clash.
	SidecarDirName = "sidecars"
)

// HLS pieces, ported from apps/cinema/ingest/src/constants.ts. A test keeps them equal, apart
// from the audio movflags, which only the downloader needs for E-AC-3 and AC-3. Every file gets
// a video-only copy and one audio copy per track.
const (
	// Video copies split on keyframes, into fragments of at least VideoMinFragDurationUS.
	FragmentedMP4Movflags  = "+frag_keyframe+empty_moov+default_base_moof"
	VideoMinFragDurationUS = "2000000"
	// Audio has no keyframes, so audio copies split every few seconds instead. The moov waits
	// for the first fragment, since ffmpeg writes E-AC-3 and AC-3 headers only from their packets.
	AudioFragmentedMP4Movflags = "+empty_moov+delay_moov+default_base_moof"
	AudioFragDurationUS        = "4000000"
	// Holds a job's HLS copies until they are uploaded.
	HLSDirName = "hls"
)

// Settings for streams that must be re-encoded.
const (
	// Codec name ffprobe gives the AAC encoder's output.
	EncodedAudioCodec = "aac"
	H264Preset        = "veryfast"
	H264CRF           = "20"
	// A keyframe every 2 seconds, so encoded video splits into 2-second fragments.
	H264KeyframeExpr   = "expr:gte(t,n_forced*2)"
	AACStereoBitrate   = "192k"
	AACSurroundBitrate = "384k"
	AACMaxChannels     = 6
	// Channels assumed when ffprobe does not report them.
	DefaultAudioChannels = 2
	// Keep this much of ffmpeg's error output to explain a failed conversion.
	FFmpegStderrTailBytes = 2000
	FFmpegBinary          = "ffmpeg"
	FFprobeBinary         = "ffprobe"
	// How long ffmpeg gets to exit after its job is cancelled before it is killed outright.
	FFmpegWaitDelay = 5 * time.Second
)

// VPN check. The downloader shares gluetun's network, so gluetun's control server is on
// loopback and answers whether the tunnel is up and which public IP traffic leaves from.
const (
	VPNStatusPath   = "/v1/vpn/status"
	VPNPublicIPPath = "/v1/publicip/ip"
	VPNStatusUp     = "running"
	// Bounds each control server call.
	VPNCheckTimeout = 10 * time.Second
	// How long startup waits for the tunnel and its public IP before giving up, since gluetun
	// looks up its public IP a moment after the tunnel connects.
	VPNStartupWait  = 2 * time.Minute
	VPNStartupRetry = 5 * time.Second
)

// BitTorrent fetching.
const (
	// A torrent that gets no metadata or no new bytes for this long fails its candidate, so the
	// API hands back the next one. Play now jobs use PlayNowStallTimeout as well.
	TorrentStallTimeout = 5 * time.Minute
	// How often a running torrent download checks its progress.
	TorrentPollInterval = time.Second
	// Pieces that straddle the chosen file and its neighbors are written to both, so a job
	// reserves room for this many extra pieces beyond the file itself.
	TorrentBoundaryPieces = 2
)

// Extensions of files picked when a torrent candidate names no file, largest first.
var VideoExtensions = []string{".mkv", ".mp4", ".m4v", ".mov", ".avi", ".webm", ".ts", ".m2ts", ".wmv", ".mpg", ".mpeg"}

// Play now jobs.
const (
	// How long a Play now claim fetches its raced candidates side by side before keeping the one
	// that moved the most bytes.
	RaceWindow = 15 * time.Second
	// A Play now candidate that fetches no new bytes for this long fails, so the next is tried
	// while the viewer waits.
	PlayNowStallTimeout = 30 * time.Second
	// Each raced candidate fetches into its own folder in the job folder, named this plus its
	// candidate index.
	RaceDirPrefix = "race-"
)

// Play now relay tokens, minted by apps/api in src/auth/tickets.ts in the Gateway ticket format
// under a secret only the API and the relay hold.
const (
	RelayTokenPrefix    = "v1."
	RelayTokenKind      = "rl"
	RelayTokenClockSkew = 30 * time.Second
	RelayMinSecretBytes = 32
	// Query parameter that carries the token, so a video element can use the link as is.
	RelayTokenParam = "token"
)

// Play now and Wait for quality relay.
const (
	// The relay keeps a job's file this long after the job finishes or is cancelled, the life
	// of a relay link, then deletes it.
	RelayKeepAfterJob = 6 * time.Hour
	// A player read waiting this long for bytes marks the job stalled on its progress report.
	RelayStallAfter = 10 * time.Second
	// The API hands out links once this much of the file's start is on disk.
	RelayServableBytes = 2 << 20
	// Tail bytes prioritized alongside the start so MP4 moov atoms and MKV cues at EOF are
	// already on disk when the relay probes the file.
	RelayServableTailBytes = 256 << 10
	// PlayNowRestPollInterval is how often a Play now fetch checks whether its video's start
	// and end are on disk, so the rest of the file can start downloading.
	PlayNowRestPollInterval = 100 * time.Millisecond
	// How often the relay checks whether a job's start is on disk.
	RelayPollInterval = 200 * time.Millisecond
	// A Wait for quality job measures its download rate over this window before it serves.
	RelayRateWindow = 30 * time.Second
	// A Wait for quality job serves once the time left to download, times this margin, is
	// under the file's duration, so playback should never catch up with the download.
	RelayStayAheadMargin = 1.25
	// Bounds request headers, so idle connections cannot pile up. Bodies stream with no limit.
	RelayReadHeaderTimeout = 10 * time.Second
	// Paths under /v1/jobs/<job id>/.
	RelayJobsPrefix       = "/v1/jobs/"
	RelayHLSName          = "index.m3u8"
	RelayHLSInitName      = "init.mp4"
	RelayHLSSegmentPrefix = "seg-"
	RelayHLSSegmentExt    = ".m4s"
	// index.m3u8 is the master playlist; it names the video playlist and the subtitle tracks.
	RelayHLSVideoPlaylistName = "video.m3u8"
	// Subtitle track n is served at subs-<n>.m3u8, and its fragment i at subs-<n>-<i>.vtt.
	RelayHLSSubtitlePrefix     = "subs-"
	RelayHLSPlaylistExt        = ".m3u8"
	RelayHLSSubtitleSegmentExt = ".vtt"
	RelayHLSSubtitleGroupID    = "subs"
	// CORS header so hls.js on the Cinema origin can fetch playlists and segments from relay.
	RelayCORSAllowOrigin = "*"
)

// Play now relay probe and HLS settings.
const (
	// Target length of each HLS segment. Exact boundaries follow keyframes when indexed.
	RelayHLSTargetSegmentDuration = 6 * time.Second
	// Minimum trailing segment length before merging it into the previous segment.
	RelayHLSMinTailSegmentDuration = time.Second
	// Fixed video timescale so init.mp4 and every on-demand segment agree on timestamps.
	RelayHLSVideoTimescale = 90000
	// Audio sample rate assumed when ffprobe does not report one.
	RelayHLSDefaultAudioSampleRate = 48000
	// Bounds probing and on-demand segment generation.
	RelayProbeTimeout   = 60 * time.Second
	RelaySegmentTimeout = 2 * time.Minute
	// Content types for HLS responses.
	RelayHLSPlaylistContentType = "application/vnd.apple.mpegurl"
	RelayHLSInitContentType     = "video/mp4"
	RelayHLSSegmentContentType  = "video/iso.segment"
	RelayHLSSubtitleContentType = "text/vtt; charset=utf-8"
	// Fragment times stay on the source timeline at RelayHLSVideoTimescale, so WebVTT cue
	// times, also on the source timeline, map to MPEG-TS time 0 at local time 0.
	RelayHLSTimestampMap = "X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000"
	// The master playlist must give a bandwidth. Used when the file's duration is unknown.
	RelayHLSFallbackBandwidth = 8_000_000
)

// Video codecs the relay can serve without re-encoding video. Matches C.2's
// REENCODE_VIDEO_CODECS: HEVC, XviD, DivX, and 10-bit H.264 fail the candidate instead.
var RelayVideoCodecs = []string{"h264", "av1"}

// Stored quality. A converted copy matches a preset by width or height, whichever reaches
// the tier first, since widescreen films are shorter than their tier (1080p is often 1920x800).
const (
	Preset4KMinWidth     = 3200
	Preset4KMinHeight    = 1800
	Preset1080pMinWidth  = 1600
	Preset1080pMinHeight = 900
	Preset720pMinWidth   = 1100
	Preset720pMinHeight  = 650
	// A 4K copy this large per hour of runtime is a remux, the bottom of the 4K Remux size
	// band in apps/api/src/lib/addons/constants.ts.
	RemuxMinGiBPerHour = 15
	// An upgrade's duration may differ from the stored copy's by the smaller of these, so a
	// different cut of the title is never swapped in.
	UpgradeDurationTolerancePercent = 2
	UpgradeDurationToleranceMax     = 2 * time.Minute
)

// Claim pause after a job is requeued for a Gateway, API, or host error, doubling with each
// such failure up to the max, so a long outage does not re-download the same job in a loop.
const (
	RetryBackoffMin = 30 * time.Second
	RetryBackoffMax = 10 * time.Minute
)

// ClaimFailureReminder is how often a claim failure that keeps happening is logged again, so an
// outage leaves a recent trace without a line on every poll.
const ClaimFailureReminder = 5 * time.Minute

// FinishRetryDelays are the waits between FinishDownloadJob tries when it fails in a way that may
// pass within seconds, so a lost reply or a TMDB or Postgres blip does not fail a finished download.
var FinishRetryDelays = []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second}

// FinishShutdownBudget is how long finishing keeps trying after shutdown starts before the job
// is released, so a short blip still saves the download without stalling the stop.
const FinishShutdownBudget = 10 * time.Second

// ShutdownBudget is how long handing an unfinished job back, or attaching a finished job's
// subtitles, may take once shutdown starts, so a restart neither waits out leases nor loses tracks.
const ShutdownBudget = 5 * time.Second
