import type { DbOrTx } from '#/db/index.js'
import { user } from '#/db/schemas/auth.js'
import { iamApiKeys } from '#/db/schemas/iam.js'
import { getTableColumns, desc, eq } from 'drizzle-orm'

import type { ApiKeyListing, ApiKeyWithOwner } from './types.js'

/** A key by the SHA-256 of the full key, with its owner. Null when no key has that hash. */
export async function getApiKeyByHash(
  db: DbOrTx,
  keyHash: string,
): Promise<ApiKeyWithOwner | null> {
  const [row] = await db
    .select({
      apiKey: iamApiKeys,
      owner: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        banned: user.banned,
        banExpires: user.banExpires,
      },
    })
    .from(iamApiKeys)
    .innerJoin(user, eq(user.id, iamApiKeys.ownerId))
    .where(eq(iamApiKeys.keyHash, keyHash))
  return row ?? null
}

/** Every key on the server, expired ones included, newest first. */
export async function getApiKeys(db: DbOrTx): Promise<ApiKeyListing[]> {
  const { keyHash: _keyHash, ...listed } = getTableColumns(iamApiKeys)
  return db
    .select({
      apiKey: listed,
      owner: { id: user.id, name: user.name, email: user.email },
    })
    .from(iamApiKeys)
    .innerJoin(user, eq(user.id, iamApiKeys.ownerId))
    .orderBy(desc(iamApiKeys.createdAt), desc(iamApiKeys.id))
}
