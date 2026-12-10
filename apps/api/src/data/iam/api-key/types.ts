import type { user } from '#/db/schemas/auth.js'
import type { iamApiKeys } from '#/db/schemas/iam.js'

/** An API key row. keyHash never leaves the API. */
export type ApiKey = typeof iamApiKeys.$inferSelect

/** What it takes to store a new API key. */
export type NewApiKey = Pick<
  typeof iamApiKeys.$inferInsert,
  | 'keyHash'
  | 'shortId'
  | 'name'
  | 'description'
  | 'ownerId'
  | 'kind'
  | 'expiresAt'
>

/** The owner fields needed to decide whether a key may still sign in. */
export type ApiKeyOwner = Pick<
  typeof user.$inferSelect,
  'id' | 'name' | 'email' | 'role' | 'banned' | 'banExpires'
>

/** A key with its owner, as found when a request presents it. */
export interface ApiKeyWithOwner {
  apiKey: ApiKey
  owner: ApiKeyOwner
}

/** A key as the Portal lists it: no hash, with the owner's name and email. */
export interface ApiKeyListing {
  apiKey: Omit<ApiKey, 'keyHash'>
  owner: Pick<ApiKeyOwner, 'id' | 'name' | 'email'>
}
