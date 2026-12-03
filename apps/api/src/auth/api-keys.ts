import { randomBytes } from 'node:crypto'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  API_KEY_LAST_USED_THROTTLE_MS,
  API_KEY_PREFIX,
  API_KEY_SHORT_ID_BYTES,
  SUPER_ADMIN_ROLE,
} from '#/auth/constants.js'
import { hasUserRole } from '#/auth/role-checks.js'
import { getApiKeyByHash } from '#/data/iam/api-key/get-api-key.js'
import type { ApiKeyOwner } from '#/data/iam/api-key/types.js'
import { touchApiKeyLastUsed } from '#/data/iam/api-key/update-api-key.js'
import type { DbOrTx } from '#/db/index.js'
import { hashSecret, newSecret } from '#/lib/secrets.js'

export interface GeneratedApiKey {
  /** The full key, shown to its creator once and never stored. */
  key: string
  shortId: string
  keyHash: string
}

/** A fresh key with the short id and hash to store for it. */
export function generateApiKey(): GeneratedApiKey {
  const shortId = randomBytes(API_KEY_SHORT_ID_BYTES).toString('hex')
  const key = `${API_KEY_PREFIX}${shortId}_${newSecret()}`
  return { key, shortId, keyHash: hashSecret(key) }
}

/**
 * The owner a key acts as, after checking the key and its owner may still sign in. Throws
 * Unauthenticated otherwise, and records the use on success.
 */
export async function authenticateApiKey(
  db: DbOrTx,
  key: string,
  now: Date,
): Promise<ApiKeyOwner> {
  const found = await getApiKeyByHash(db, hashSecret(key))
  if (!found) {
    throw unauthenticated('unknown API key')
  }
  const { apiKey, owner } = found
  if (apiKey.expiresAt && apiKey.expiresAt <= now) {
    throw unauthenticated('API key expired')
  }
  if (owner.banned && (!owner.banExpires || owner.banExpires > now)) {
    throw unauthenticated('API key owner is banned')
  }
  if (!hasUserRole(owner.role, SUPER_ADMIN_ROLE)) {
    throw unauthenticated('API key owner is not a Super-Admin')
  }
  await touchApiKeyLastUsed(
    db,
    apiKey.id,
    now,
    new Date(now.getTime() - API_KEY_LAST_USED_THROTTLE_MS),
  )
  return owner
}

function unauthenticated(message: string): ConnectError {
  return new ConnectError(message, Code.Unauthenticated)
}
