import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import type { cinemaAudioTracks } from '#/db/schemas/cinema.js'

/** An audio track row in cinema.audio_tracks. */
export type AudioTrackRow = typeof cinemaAudioTracks.$inferSelect

/** An audio track of the stored copy of a movie or episode. */
export interface StoredAudioTrack {
  target: DownloadTarget
  track: AudioTrackRow
}

/** A stored surround track that waits for a stereo fallback, with the object it is stored as. */
export interface WaitingAudioTrack {
  id: string
  objectId: string
}

/** How many surround tracks still wait for a stereo fallback, and how many can never get one. */
export interface StereoFallbackCounts {
  waiting: number
  failed: number
}

/** What it takes to record an audio track belonging to a media file. */
export type NewAudioTrack = Pick<
  typeof cinemaAudioTracks.$inferInsert,
  | 'streamIndex'
  | 'language'
  | 'label'
  | 'codec'
  | 'channels'
  | 'isDefault'
  | 'objectId'
  | 'aacFallbackObjectId'
>
