import type { DbOrTx } from '#/db/index.js'
import { iamSharedLibraryCaps } from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import { eq } from 'drizzle-orm'

/** An app's shared library cap, or null when it has none. */
export async function getSharedLibraryCapBytes(
  db: DbOrTx,
  app: IamApp,
): Promise<bigint | null> {
  const [row] = await db
    .select({ capBytes: iamSharedLibraryCaps.capBytes })
    .from(iamSharedLibraryCaps)
    .where(eq(iamSharedLibraryCaps.app, app))
  return row?.capBytes ?? null
}
