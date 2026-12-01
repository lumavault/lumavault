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

/** A text subtitle track converted to WebVTT, waiting to be archived. */
export interface PreparedSubtitle {
  vttPath: string
  language: string | null
  label: string
  isDefault: boolean
  isForced: boolean
}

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
    signal?: AbortSignal,
  ): Promise<string>
}
