// How often the ingest worker scans the ingest folder.
export const INGEST_INTERVAL_MS = 60_000

// A top-level entry is ingested only after none of its files changed for this long, so
// downloads and copies still in progress are left alone.
export const INGEST_SETTLE_MS = 2 * 60_000

// Wait this long before retrying a video whose conversion or upload failed.
export const INGEST_FAILURE_RETRY_MS = 60 * 60_000

// Prefix for the scratch folder that holds converted files until they are uploaded.
export const INGEST_WORK_DIR_PREFIX = 'lumavault-ingest-'

export const VIDEO_EXTENSIONS = new Set([
  '.mkv',
  '.mp4',
  '.m4v',
  '.mov',
  '.avi',
  '.webm',
  '.ts',
  '.m2ts',
  '.wmv',
  '.mpg',
  '.mpeg',
])

export const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.vtt'])

// Files that download clients and copy tools write while a transfer is still running.
export const PARTIAL_EXTENSIONS = new Set([
  '.part',
  '.partial',
  '.!qb',
  '.!ut',
  '.crdownload',
  '.tmp',
])

// Sample clips shipped with releases are never worth ingesting.
export const SAMPLE_RE = /(?:^|[\s._\-[(])sample(?:$|[\s._\-\])])/i

// Video codecs current browsers play from MP4 without re-encoding.
export const BROWSER_VIDEO_CODECS = new Set(['h264', 'hevc', 'av1'])

// 10-bit H.264 decodes in almost no browser, so only these pixel formats are copied as-is.
export const BROWSER_H264_PIXEL_FORMATS = new Set(['yuv420p', 'yuvj420p'])

export const BROWSER_AUDIO_CODECS = new Set(['aac', 'mp3'])

// Audio codecs copied as-is into an HLS audio rendition. The rest, MP3 included, become AAC.
export const HLS_AUDIO_COPY_CODECS = new Set(['aac'])

// Subtitle codecs ffmpeg can turn into WebVTT. Image formats such as PGS would need OCR.
export const TEXT_SUBTITLE_CODECS = new Set([
  'subrip',
  'srt',
  'ass',
  'ssa',
  'webvtt',
  'mov_text',
  'text',
])

// Settings for streams that must be re-encoded.
export const H264_PRESET = 'veryfast'
export const H264_CRF = '20'
// A keyframe every 2 seconds, so encoded video splits into 2-second fragments.
export const H264_KEYFRAME_EXPR = 'expr:gte(t,n_forced*2)'
export const AAC_STEREO_BITRATE = '192k'
export const AAC_SURROUND_BITRATE = '384k'
export const AAC_MAX_CHANNELS = 6

// ffprobe and ffmpeg write little to stdout, but subtitle dumps can be large.
export const FFMPEG_MAX_BUFFER_BYTES = 64 * 1024 * 1024

// Keep this much of ffmpeg's error output to explain a failed conversion.
export const FFMPEG_STDERR_TAIL_CHARS = 2_000

// Where the API mounts its Connect services.
export const RPC_PREFIX = '/api/rpc'

// Header that carries the API key on every API call.
export const API_KEY_HEADER = 'x-api-key'

export const MP4_MIME_TYPE = 'video/mp4'
export const VTT_MIME_TYPE = 'text/vtt'
export const AUDIO_MP4_MIME_TYPE = 'audio/mp4'

export const MP4_FASTSTART_MOVFLAGS = '+faststart'

// Fragmented MP4 flags for video-only HLS renditions, split on video keyframes into fragments
// of at least VIDEO_MIN_FRAG_DURATION_US microseconds.
export const FRAGMENTED_MP4_MOVFLAGS =
  '+frag_keyframe+empty_moov+default_base_moof'
export const VIDEO_MIN_FRAG_DURATION_US = '2000000'

// Audio-only fMP4 flags and fragment length in microseconds. Audio streams have no video
// keyframes, so frag_duration splits them into regular segments instead of one giant fragment.
export const AUDIO_FRAGMENTED_MP4_MOVFLAGS = '+empty_moov+default_base_moof'
export const AUDIO_FRAG_DURATION_US = '4000000'

// Written beside archived WebVTT files waiting to be uploaded or retried.
export const SUBTITLE_MANIFEST_NAME = 'tracks.json'
