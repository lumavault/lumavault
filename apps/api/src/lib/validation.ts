// Input schemas and parsers shared by every RPC handler, so each field has one rule.
import { Code, ConnectError } from '@connectrpc/connect'
import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  API_KEY_DESCRIPTION_MAX_LENGTH,
  API_KEY_NAME_MAX_LENGTH,
} from '#/auth/constants.js'
import { MAX_PG_BIGINT, MAX_PG_INT } from '#/db/constants.js'
import { API_KEY_KINDS } from '#/iam/constants.js'
import { MAX_FILENAME_LENGTH } from '#/lib/constants.js'
import { z } from 'zod'

export const emailSchema = z.email()
export const uuidSchema = z.uuid()
export const nonNegativeBigintSchema = z.bigint().min(0n).max(MAX_PG_BIGINT)

/** Schema for a required, trimmed UUID string field. */
export function requiredUuidSchema(field: string) {
  return z
    .string()
    .trim()
    .min(1, `${field} is required`)
    .refine(
      (value) => uuidSchema.safeParse(value).success,
      `${field} is not a valid ID`,
    )
}

/** Schema for a repeated field of one to max UUIDs, with repeats dropped. */
export function requiredUuidListSchema(field: string, max: number) {
  return z
    .array(z.uuid(`${field} must all be valid IDs`))
    .min(1, `${field} is required`)
    .max(max, `${field} must have at most ${max} entries`)
    .transform((ids) => [...new Set(ids)])
}

/** Schema for a required, trimmed absolute URL string field. */
export function requiredUrlSchema(field: string) {
  return z
    .string()
    .trim()
    .min(1, `${field} is required`)
    .refine((value) => URL.canParse(value), `${field} is not a valid link`)
}

function hasNoPathSeparator(value: string): boolean {
  return !/[/\\]/.test(value)
}

/** Schema for a required, trimmed Storage Gateway object ID without path separators. */
export function requiredObjectIdSchema(field = 'object_id') {
  return z
    .string()
    .trim()
    .min(1, `${field} is required`)
    .refine(
      (value) => value !== '.' && value !== '..' && hasNoPathSeparator(value),
      `${field} is not valid`,
    )
}

/** Schema for a required file name: trimmed, not too long, with no path separators. */
export function requiredFilenameSchema(field: string) {
  return z
    .string()
    .trim()
    .min(1, `${field} is required`)
    .max(MAX_FILENAME_LENGTH, `${field} is too long`)
    .refine(hasNoPathSeparator, `${field} is not valid`)
}

/** Schema for a required lowercase hex SHA-256 field. */
export function requiredSha256Schema(field: string) {
  return z
    .string()
    .min(1, `${field} is required`)
    .regex(/^[0-9a-f]{64}$/, `${field} must be a lowercase hex SHA-256`)
}

/** Schema for a positive signed 32-bit Postgres integer field. */
export function positiveIntSchema(field: string) {
  return z
    .number({ error: `${field} must be a whole number` })
    .int(`${field} must be a whole number`)
    .min(1, `${field} must be positive`)
    .max(MAX_PG_INT, `${field} must be at most ${MAX_PG_INT}`)
}

/**
 * Schema for a TmdbTitleRef: a movie or series kind and a positive TMDB ID, parsed into the kind
 * the database stores. The kind is part of the key, as movies and series share TMDB numbers.
 */
export function tmdbTitleRefSchema(field: string) {
  return z.object(
    {
      kind: z
        .union([z.literal(CatalogKind.MOVIE), z.literal(CatalogKind.SERIES)], {
          error: `${field} kind must be movie or series`,
        })
        .transform((kind) =>
          kind === CatalogKind.MOVIE ? ('movie' as const) : ('series' as const),
        ),
      tmdbId: positiveIntSchema('tmdb_id'),
    },
    { error: `${field} is required` },
  )
}

/** Schema for a non-negative signed 32-bit Postgres integer field. */
export function nonNegativeIntSchema(field: string) {
  return z
    .number({ error: `${field} must be a whole number` })
    .int(`${field} must be a whole number`)
    .min(0, `${field} must be non-negative`)
    .max(MAX_PG_INT, `${field} must be at most ${MAX_PG_INT}`)
}

/** Schema for a repeated field with at most max entries. */
export function maxItemsSchema(field: string, max: number) {
  return z
    .array(z.unknown())
    .max(max, `${field} must have at most ${max} entries`)
}

/** Schema for a new API key. An expiry, when set, must be after now; null means never. */
export function newApiKeySchema(now: Date) {
  return z.object({
    name: z
      .string()
      .trim()
      .min(1, 'name is required')
      .max(
        API_KEY_NAME_MAX_LENGTH,
        `name must be at most ${API_KEY_NAME_MAX_LENGTH} characters`,
      ),
    description: z
      .string()
      .trim()
      .max(
        API_KEY_DESCRIPTION_MAX_LENGTH,
        `description must be at most ${API_KEY_DESCRIPTION_MAX_LENGTH} characters`,
      ),
    expiresAt: z
      .date()
      .refine((d) => d > now, 'expires_at must be in the future')
      .nullable(),
    kind: z.enum(API_KEY_KINDS),
  })
}

/** An audio language as a lowercase ISO 639-1 code such as hi, or empty for none. */
export const audioLanguageSchema = z
  .string()
  .regex(/^([a-z]{2})?$/, 'audio_language must be a lowercase ISO 639-1 code')

/** A time a client says something happened, as a valid date no earlier than 1970. */
export const watchedAtSchema = z
  .date('watched_at must be a valid time')
  .min(new Date(0), 'watched_at must not be before 1970')

function millisecondsSchema(field: string) {
  return z
    .number({ error: `${field} must be a whole number` })
    .int(`${field} must be a whole number`)
    .min(0, `${field} must be non-negative`)
}

/**
 * The JSON body a signed progress link accepts: a position and a length in whole milliseconds.
 * Keys it does not know are dropped, so a newer player can send more.
 */
export const progressLinkBodySchema = z.object(
  {
    positionMs: millisecondsSchema('positionMs'),
    durationMs: millisecondsSchema('durationMs'),
  },
  { error: 'body must be a JSON object' },
)

/** Parses value with schema or throws an InvalidArgument ConnectError. */
export function parseInput<T extends z.ZodType>(
  schema: T,
  value: unknown,
  message?: string,
): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success) {
    const detail = result.error.issues[0]?.message ?? 'invalid argument'
    throw new ConnectError(message ?? detail, Code.InvalidArgument)
  }
  return result.data
}

/** Parses a non-negative Postgres bigint field, throwing InvalidArgument when out of range. */
export function parseNonNegativeBigint(value: bigint, field: string): bigint {
  return parseInput(
    nonNegativeBigintSchema,
    value,
    `${field} must be between 0 and ${MAX_PG_BIGINT}`,
  )
}

/**
 * Normalizes a BCP-47, ISO 639-2/B, or ISO 639-2/T language tag to its canonical BCP-47 form.
 * Treats empty strings and und (undetermined) as null, and rejects malformed tags.
 */
export function normalizeLanguageCode(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  let locale: Intl.Locale
  try {
    locale = new Intl.Locale(trimmed)
  } catch {
    throw new ConnectError(
      'language must be a valid BCP-47 tag',
      Code.InvalidArgument,
    )
  }
  if (locale.language === 'und') {
    return null
  }
  return locale.toString()
}
