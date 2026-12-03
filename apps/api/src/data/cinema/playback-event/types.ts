import type { MediaFileTarget } from '#/data/cinema/media-file/types.js'
import type { cinemaPlaybackEventKind } from '#/db/schemas/cinema/storage.js'

/** playback for a streaming link, offline_download for an Apple offline download link. */
export type PlaybackEventKindValue =
  (typeof cinemaPlaybackEventKind.enumValues)[number]

/** One playback or offline download link handed to a viewer. */
export interface CreatePlaybackEventInput {
  userId: string
  target: MediaFileTarget
  mediaFileId: string
  kind: PlaybackEventKindValue
}
