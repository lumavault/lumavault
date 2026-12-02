/** One stream from ffprobe, trimmed to what the ingest worker reads. */
export interface ProbedStream {
  index: number
  /** video, audio, subtitle, data, or attachment. */
  type: string
  codec: string
  pixelFormat: string
  channels: number
  /** Lowercase language tag, or null when the file gave none. */
  language: string | null
  title: string
  isDefault: boolean
  isForced: boolean
  isAttachedPicture: boolean
}

/** What ffprobe says about a media file. */
export interface ProbedMedia {
  /** Null when the container gives no duration, so progress cannot be measured. */
  durationSeconds: number | null
  streams: ProbedStream[]
}

/** A file found under the ingest folder. */
export interface IngestFile {
  path: string
  mtimeMs: number
}

/** A subtitle file shipped beside a video, with what its name says about it. */
export interface SidecarSubtitle {
  path: string
  language: string | null
  label: string
  isForced: boolean
}

/** A video to ingest and the sidecar subtitle files that belong to it. */
export interface VideoPlan {
  path: string
  sidecars: SidecarSubtitle[]
}

/**
 * One top-level entry of the ingest folder: a folder, or a loose video with its sidecar
 * subtitles, or a loose leftover file. Everything in paths is deleted once its videos are in.
 */
export interface IngestRelease {
  /** Top-level paths that make up this release. */
  paths: string[]
  files: IngestFile[]
  videos: VideoPlan[]
}

export interface IngestSweepSummary {
  ingested: number
  failed: number
  /** Releases removed from the ingest folder, including ones with nothing to ingest. */
  removed: number
}

/** A text subtitle track converted to WebVTT, ready to upload or archive. */
export interface PreparedSubtitle {
  vttPath: string
  language: string | null
  label: string
  isDefault: boolean
  isForced: boolean
}

/** Input for uploading one WebVTT subtitle track to an existing media file. */
export interface AddSubtitleInput {
  mediaFileId: string
  vttPath: string
  filename: string
  language: string | null
  label: string
  isDefault: boolean
  isForced: boolean
}

/** An audio stream from the converted MP4, with an optional extracted fMP4 rendition. */
export interface PreparedAudioTrack {
  streamIndex: number
  /** Canonical BCP-47 language tag, or empty string when unknown or unrecognized. */
  language: string
  label: string
  codec: string
  channels: number
  isDefault: boolean
  renditionPath?: string
  renditionFilename?: string
}

/** Summary of a media file in the shared library, returned by ListMediaFiles. */
export interface ListedMediaFile {
  id: string
  objectId: string
  filename: string
  sizeBytes: bigint
}

/** One audio track already recorded on a media file in the library. */
export interface RecordedAudioTrack {
  id: string
  streamIndex: number
  language: string
  label: string
  codec: string
  channels: number
  isDefault: boolean
}

/** Signed Storage Gateway stream URL, recorded audio tracks, and HLS video status for one media file. */
export interface MediaFileStream {
  url: string
  audioTracks: RecordedAudioTrack[]
  hasHlsVideo: boolean
}

/** Input for updating a media file's audio tracks and optionally swapping its video or HLS video object. */
export interface UpdateMediaFileAudioInput {
  mediaFileId: string
  videoPath?: string
  videoFilename?: string
  hlsVideoPath?: string
  hlsVideoFilename?: string
  audioTracks: PreparedAudioTrack[]
}

/** Totals reported at the end of a backfill-audio run. */
export interface BackfillAudioSummary {
  scanned: number
  skipped: number
  recordedSingle: number
  remuxedMulti: number
  failed: number
}

/**
 * Steps of adding a video to the library. Finishing is the AddMediaFile call, which runs to the
 * end even when the tool is stopping.
 */
export type UploadStep = 'hashing' | 'uploading' | 'finishing'

/** The shared Cinema library, reached as a Super-Admin through the public API. */
export interface Library {
  /**
   * Returns the signed-in user's email, or throws when the token is invalid or not a
   * Super-Admin. Each call also keeps the session from expiring while idle.
   */
  checkSuperAdmin(signal?: AbortSignal): Promise<string>
  /**
   * Uploads an MP4 to the shared library and returns its media file ID. Cancels the upload
   * reservation if any step fails or the signal aborts.
   */
  addVideo(
    path: string,
    filename: string,
    options?: {
      signal?: AbortSignal
      /** Percent is 0 to 100, or null for a step that cannot measure it. */
      onProgress?: (step: UploadStep, percent: number | null) => void
      audioTracks?: PreparedAudioTrack[]
      hlsVideoPath?: string
      hlsVideoFilename?: string
    },
  ): Promise<string>
  /**
   * Returns true when the media file exists on the server, false when ListSubtitleTracks
   * returns NotFound, and rethrows any other error.
   */
  hasMediaFile(mediaFileId: string, signal?: AbortSignal): Promise<boolean>
  /**
   * Uploads one WebVTT file as a subtitle track on an existing media file and returns the new
   * subtitle track ID. Cancels the upload reservation if any step fails.
   */
  addSubtitle(
    input: AddSubtitleInput,
    options?: { signal?: AbortSignal },
  ): Promise<string>
  /** Lists every media file in the shared library by paginating ListMediaFiles. */
  listMediaFiles(options?: { signal?: AbortSignal }): Promise<ListedMediaFile[]>
  /** Returns a short-lived signed stream URL and current audio tracks for one media file. */
  getMediaFileStream(
    mediaFileId: string,
    signal?: AbortSignal,
  ): Promise<MediaFileStream>
  /**
   * Replaces a media file's recorded audio tracks in place, uploading a replacement video and
   * any extracted audio renditions first. Cancels all upload reservations on failure.
   */
  updateMediaFileAudio(
    input: UpdateMediaFileAudioInput,
    options?: { signal?: AbortSignal },
  ): Promise<void>
}

/** What a video is doing right now. */
export type VideoStep =
  'probing' | 'converting' | 'subtitles' | UploadStep | 'uploading-subtitles'

/** A release as seen by one scan, for progress display. */
export interface ScannedRelease {
  /** Folder or file name at the top of the ingest folder. */
  name: string
  /** When it counts as settled; Infinity while a partial download is in it. */
  readyAt: number
  videos: { path: string; name: string; retryAt: number | null }[]
}

/** Everything the ingest tool reports while it runs, in order. */
export type IngestEvent =
  | { type: 'ready'; email: string; ingestDir: string }
  | { type: 'scan'; at: number; releases: ScannedRelease[] }
  | { type: 'step'; video: string; step: VideoStep; percent: number | null }
  | { type: 'ingested'; video: string; mediaFileId: string }
  | { type: 'failed'; video: string; message: string; retryAt: number }
  | { type: 'removed'; release: string; hadVideos: boolean }
  | { type: 'subtitles-imported'; mediaFileId: string; count: number }
  | { type: 'subtitle-warning'; message: string }
  | { type: 'idle'; nextScanAt: number }
  | { type: 'error'; message: string }
