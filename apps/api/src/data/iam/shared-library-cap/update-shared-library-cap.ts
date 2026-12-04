import type { DbOrTx } from '#/db/index.js'
import { iamSharedLibraryCaps } from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import { eq } from 'drizzle-orm'

/** Sets an app's shared library cap. Null removes it, so the library has no cap. */
export async function setSharedLibraryCapBytes(
  db: DbOrTx,
  app: IamApp,
  capBytes: bigint | null,
): Promise<void> {
  if (capBytes === null) {
    await db
      .delete(iamSharedLibraryCaps)
      .where(eq(iamSharedLibraryCaps.app, app))
    return
  }
  await db
    .insert(iamSharedLibraryCaps)
    .values({ app, capBytes })
    .onConflictDoUpdate({
      target: iamSharedLibraryCaps.app,
      set: { capBytes },
    })
}
