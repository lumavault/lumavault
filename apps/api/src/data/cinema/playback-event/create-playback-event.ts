import type { DbOrTx } from '#/db/index.js'
import { cinemaPlaybackEvents } from '#/db/schemas/cinema/storage.js'

import type { CreatePlaybackEventInput } from './types.js'

/** Logs one playback or offline download link handed to a viewer. */
export async function createPlaybackEvent(
  db: DbOrTx,
  input: CreatePlaybackEventInput,
): Promise<void> {
  await db.insert(cinemaPlaybackEvents).values({
    userId: input.userId,
    movieId: input.target.kind === 'movie' ? input.target.id : null,
    episodeId: input.target.kind === 'episode' ? input.target.id : null,
    mediaFileId: input.mediaFileId,
    kind: input.kind,
  })
}
