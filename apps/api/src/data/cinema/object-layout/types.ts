import type { cinemaVideoRange } from '#/db/schemas/cinema.js'

export type VideoRangeValue = (typeof cinemaVideoRange.enumValues)[number]

/** One fragment of a stored fMP4, as HLS media and I-frame playlists name it. */
export interface ObjectLayoutFragment {
  offset: number
  length: number
  durationSeconds: number
  // Bytes from the fragment's start through its first sample, a keyframe.
  iframeLength: number
}

/** The saved layout of one stored fMP4 object. */
export interface ObjectLayout {
  sizeBytes: number
  initLength: number | null
  codec: string | null
  width: number | null
  height: number | null
  videoRange: VideoRangeValue | null
  // Average frames per second. Null for audio and for video read before this was saved.
  frameRate: number | null
  // E-AC-3 audio whose header marks Dolby Atmos.
  atmos: boolean
  fragments: ObjectLayoutFragment[]
}
