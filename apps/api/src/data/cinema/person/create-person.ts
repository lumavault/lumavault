import type { DbOrTx } from '#/db/index.js'
import { cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import type { TmdbPerson } from '#/lib/tmdb/index.js'
import { inArray, or, sql } from 'drizzle-orm'

/**
 * Inserts each TMDB person or refreshes their name and photo path, and returns the stored
 * person ID for each TMDB person ID. A person credited twice is stored once, and a person
 * with a blank name is skipped.
 */
export async function createPeople(
  db: DbOrTx,
  people: TmdbPerson[],
): Promise<Map<number, string>> {
  const byTmdbId = new Map(
    people
      .map((p) => ({ ...p, name: p.name.trim() }))
      .filter((p) => p.name)
      .map((p) => [p.tmdbId, p]),
  )
  if (byTmdbId.size === 0) {
    return new Map()
  }
  // Sorted, so two saves sharing people lock them in the same order.
  const values = [...byTmdbId.values()]
    .sort((a, b) => a.tmdbId - b.tmdbId)
    .map((p) => ({ tmdbId: p.tmdbId, name: p.name, photoPath: p.profilePath }))
  await db
    .insert(cinemaPeople)
    .values(values)
    .onConflictDoUpdate({
      target: cinemaPeople.tmdbId,
      set: {
        name: sql`excluded.name`,
        photoPath: sql`excluded.photo_path`,
        updatedAt: new Date(),
      },
      // Leaves unchanged people alone, so updatedAt keeps meaning their row changed.
      setWhere: or(
        sql`${cinemaPeople.name} is distinct from excluded.name`,
        sql`${cinemaPeople.photoPath} is distinct from excluded.photo_path`,
      ),
    })
  const rows = await db
    .select({ id: cinemaPeople.id, tmdbId: cinemaPeople.tmdbId })
    .from(cinemaPeople)
    .where(inArray(cinemaPeople.tmdbId, [...byTmdbId.keys()]))
  return new Map(rows.map((r) => [r.tmdbId, r.id]))
}
