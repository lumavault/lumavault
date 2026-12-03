import type { DbOrTx } from '#/db/index.js'
import { iamApiKeys } from '#/db/schemas/iam.js'

import type { ApiKey, NewApiKey } from './types.js'

export async function createApiKey(
  db: DbOrTx,
  input: NewApiKey,
): Promise<ApiKey> {
  const [row] = await db.insert(iamApiKeys).values(input).returning()
  return row!
}
