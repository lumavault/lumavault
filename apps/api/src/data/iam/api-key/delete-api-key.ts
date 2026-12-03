import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { iamApiKeys } from '#/db/schemas/iam.js'
import { eq } from 'drizzle-orm'

/** Deletes a key and reports whether it existed. False for an unknown or malformed ID. */
export async function deleteApiKey(
  db: DbOrTx,
  apiKeyId: string,
): Promise<boolean> {
  const rows = await db
    .delete(iamApiKeys)
    .where(eq(iamApiKeys.id, uuid(apiKeyId)))
    .returning({ id: iamApiKeys.id })
    .catch(noRowsOnBadUuid)
  return rows.length > 0
}
