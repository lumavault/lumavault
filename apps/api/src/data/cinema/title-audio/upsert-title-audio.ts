import type { DbOrTx } from '#/db/index.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { sql } from 'drizzle-orm'

import type { AudioTitle } from './types.js'

/** Saves a title's main audio language and when it was set, replacing any saved one. */
export async function upsertTitleAudio(
  db: DbOrTx,
  title: AudioTitle,
  language: string,
): Promise<void> {
  await db
    .insert(cinemaTitleAudio)
    .values({ kind: title.kind, tmdbId: title.tmdbId, language })
    .onConflictDoUpdate({
      target: [cinemaTitleAudio.kind, cinemaTitleAudio.tmdbId],
      set: { language, setAt: sql`now()` },
    })
}
