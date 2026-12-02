import type { DbOrTx } from '#/db/index.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { asc, eq } from 'drizzle-orm'

import type { SourceRow } from './types.js'

/** The source registered at a manifest link, or null. */
export async function getSourceByManifestUrl(
  db: DbOrTx,
  manifestUrl: string,
): Promise<SourceRow | null> {
  const [row] = await db
    .select()
    .from(cinemaSources)
    .where(eq(cinemaSources.manifestUrl, manifestUrl))
  return row ?? null
}

/** Every registered source, enabled or not, oldest first. */
export async function listSources(db: DbOrTx): Promise<SourceRow[]> {
  return db
    .select()
    .from(cinemaSources)
    .orderBy(asc(cinemaSources.createdAt), asc(cinemaSources.id))
}

/** Every enabled source, oldest first. */
export async function listEnabledSources(db: DbOrTx): Promise<SourceRow[]> {
  return db
    .select()
    .from(cinemaSources)
    .where(eq(cinemaSources.enabled, true))
    .orderBy(asc(cinemaSources.createdAt), asc(cinemaSources.id))
}
