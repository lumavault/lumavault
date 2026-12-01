import type { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'

/** A subtitle track row in cinema.subtitle_tracks. */
export type SubtitleTrackRow = typeof cinemaSubtitleTracks.$inferSelect

/** What it takes to record a stored WebVTT subtitle object for a media file. */
export type NewSubtitleTrack = Pick<
  typeof cinemaSubtitleTracks.$inferInsert,
  | 'mediaFileId'
  | 'objectId'
  | 'language'
  | 'label'
  | 'isDefault'
  | 'isForced'
  | 'position'
>
