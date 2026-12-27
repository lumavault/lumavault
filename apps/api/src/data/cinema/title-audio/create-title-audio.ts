import type { DbOrTx } from '#/db/index.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'

import type { AudioTitle } from './types.js'

/**
 * Saves a title's main audio language when it has none. A concurrent first save for the same
 * title waits for the other transaction, then leaves its language in place. Returns whether it
 * was saved.
 */
export async function createTitleAudioIfNone(
  db: DbOrTx,
  title: AudioTitle,
  language: string,
): Promise<boolean> {
  const rows = await db
    .insert(cinemaTitleAudio)
    .values({ kind: title.kind, tmdbId: title.tmdbId, language })
    .onConflictDoNothing()
    .returning({ tmdbId: cinemaTitleAudio.tmdbId })
  return rows.length > 0
}
