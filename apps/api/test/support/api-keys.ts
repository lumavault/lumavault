import { randomBytes } from 'node:crypto'
import { API_KEY_KIND_SUPER_ADMIN } from '#/iam/constants.js'
import type { NewApiKey } from '#/data/iam/api-key/types.js'
import { hashSecret, newSecret } from '#/lib/secrets.js'

/** A valid API key row for ownerId, with a fresh hash and short id. */
export function newApiKeyRow(
  ownerId: string,
  overrides: Partial<NewApiKey> = {},
): NewApiKey {
  return {
    keyHash: hashSecret(newSecret()),
    shortId: randomBytes(8).toString('hex'),
    name: 'ingest',
    description: '',
    ownerId,
    kind: API_KEY_KIND_SUPER_ADMIN,
    expiresAt: null,
    ...overrides,
  }
}
