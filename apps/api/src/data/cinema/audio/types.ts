import type { cinemaAudioTracks } from '#/db/schemas/cinema.js'

/** An audio track row in cinema.audio_tracks. */
export type AudioTrackRow = typeof cinemaAudioTracks.$inferSelect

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
