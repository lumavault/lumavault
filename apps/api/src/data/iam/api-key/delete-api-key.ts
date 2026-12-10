import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { iamApiKeys } from '#/db/schemas/iam.js'
import { eq } from 'drizzle-orm'

import type { ApiKey } from './types.js'

/** Deletes a key and returns it. Null for an unknown or malformed ID. */
export async function deleteApiKey(
  db: DbOrTx,
  apiKeyId: string,
): Promise<ApiKey | null> {
  const [row] = await db
    .delete(iamApiKeys)
    .where(eq(iamApiKeys.id, uuid(apiKeyId)))
    .returning()
    .catch(noRowsOnBadUuid)
  return row ?? null
}
