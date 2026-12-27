import { listEnabledSources } from '#/data/cinema/source/get-source.js'
import { getAvailableTitles } from '#/data/cinema/title-availability/get-title-availability.js'
import type { TitleKind } from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'

interface SimilarEntry {
  kind: TitleKind
  tmdbId: number
}

/**
 * Keeps every library similar title and only the outside ones a source can provide, in the
 * given order. With no source enabled no outside title stays. Costs at most two queries however
 * many titles there are, and none when every title is in the library.
 */
export async function keepAvailableSimilar<T extends SimilarEntry>(
  db: DbOrTx,
  similar: T[],
  isOutside: (title: T) => boolean,
): Promise<T[]> {
  const outside = similar.filter(isOutside)
  if (outside.length === 0) {
    return similar
  }
  const sources = await listEnabledSources(db)
  const available =
    sources.length === 0 ? [] : await getAvailableTitles(db, outside)
  const keys = new Set(available.map((t) => `${t.kind}:${t.tmdbId}`))
  return similar.filter(
    (t) => !isOutside(t) || keys.has(`${t.kind}:${t.tmdbId}`),
  )
}
