import type { DbOrTx } from '#/db/index.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { and, eq } from 'drizzle-orm'

import type { AudioTitle, TitleAudioRow } from './types.js'

/** A title's saved main audio language, or null when it uses its original language. */
export async function getTitleAudio(
  db: DbOrTx,
  title: AudioTitle,
): Promise<TitleAudioRow | null> {
  const [row] = await db
    .select()
    .from(cinemaTitleAudio)
    .where(
      and(
        eq(cinemaTitleAudio.kind, title.kind),
        eq(cinemaTitleAudio.tmdbId, title.tmdbId),
      ),
    )
    .limit(1)
  return row ?? null
}
