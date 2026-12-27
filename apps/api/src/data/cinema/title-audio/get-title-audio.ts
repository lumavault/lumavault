import type { DbOrTx } from '#/db/index.js'
import { cinemaTitleAudio } from '#/db/schemas/cinema/title-audio.js'
import { and, eq, inArray, or } from 'drizzle-orm'

import { tmdbIdsByKind } from './audio-title.js'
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

/** The saved main audio languages of the given titles, leaving out titles with none saved. */
export async function getTitleAudios(
  db: DbOrTx,
  titles: readonly AudioTitle[],
): Promise<TitleAudioRow[]> {
  const { movieIds, seriesIds } = tmdbIdsByKind(titles)
  return db
    .select()
    .from(cinemaTitleAudio)
    .where(
      or(
        and(
          eq(cinemaTitleAudio.kind, 'movie'),
          inArray(cinemaTitleAudio.tmdbId, movieIds),
        ),
        and(
          eq(cinemaTitleAudio.kind, 'series'),
          inArray(cinemaTitleAudio.tmdbId, seriesIds),
        ),
      ),
    )
}
