import type { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'

/** A subtitle track row in cinema.subtitle_tracks. */
export type SubtitleTrackRow = typeof cinemaSubtitleTracks.$inferSelect

/** What it takes to record a newly uploaded WebVTT subtitle track. */
export type NewSubtitleTrack = Pick<
  typeof cinemaSubtitleTracks.$inferInsert,
  | 'mediaFileId'
  | 'objectId'
  | 'language'
  | 'label'
  | 'isDefault'
  | 'isForced'
  | 'source'
>
