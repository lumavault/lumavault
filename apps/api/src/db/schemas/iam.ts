import {
  API_KEY_KINDS,
  API_KEY_SHORT_ID_PATTERN,
  DEFAULT_MEMBER_LIMIT,
  IAM_APPS,
  INSTANCE_SETTINGS_ID,
  SECRET_HASH_PATTERN,
  type IamApp,
} from '#/iam/constants.js'
import { sql, type SQL } from 'drizzle-orm'
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type PgColumn,
} from 'drizzle-orm/pg-core'

import { organization, user } from './auth.js'
import { iamSchema } from './namespaces.js'

// Every table in the iam Postgres schema: household allowances and storage accounting,
// invites, upload reservations and claims, Apple TV pairing, API keys, the audit trail,
// and background worker run history.

// Enums

export const iamApp = iamSchema.enum('app', IAM_APPS)

export const apiKeyKind = iamSchema.enum('api_key_kind', API_KEY_KINDS)

export const uploadReservationStatus = iamSchema.enum(
  'upload_reservation_status',
  ['pending', 'finished', 'cancelled', 'expired'],
)

// Each kind of audited action. The target type of a row follows from its action.
export const auditAction = iamSchema.enum('audit_action', [
  'instance.storage_limit_set',
  'instance.library_cap_set',
  'setup.complete',
  'household.invite_create',
  'household.invite_revoke',
  'household.allowance_update',
  'member.invite_create',
  'member.invite_cancel',
  'member.role_update',
  'member.ownership_transfer',
  'api_key.create',
  'api_key.revoke',
  'worker.run',
  'user.password_set',
  'auth.sign_in',
  'auth.sign_in_failed',
  'auth.magic_link_request',
  'auth.password_reset_request',
  'auth.password_reset',
  'cinema.media_file_delete',
  'cinema.media_file_evict',
  'cinema.source_add',
  'cinema.source_enable',
  'cinema.source_remove',
])

export const workerRunTrigger = iamSchema.enum('worker_run_trigger', [
  'scheduled',
  'manual',
])

export const workerRunStatus = iamSchema.enum('worker_run_status', [
  'succeeded',
  'failed',
])

export const pairingStatus = iamSchema.enum('pairing_status', [
  'pending',
  'approved',
  'claimed',
  'expired',
])

// Households

// Enabled apps are a text array checked against the app list. drizzle-kit keeps re-altering
// enum arrays and array defaults, so tables use a plain array with this check and a
// default set in code.
function enabledAppsCheck(table: string, column: PgColumn) {
  const allowed: SQL = sql.raw(
    `array[${IAM_APPS.map((a) => `'${a}'`).join(', ')}]::text[]`,
  )
  return check(`${table}_enabled_apps_known`, sql`${column} <@ ${allowed}`)
}

// Postgres passes a check whose value is null, so this also fits nullable columns.
function nonnegativeCheck(table: string, column: PgColumn) {
  return check(`${table}_${column.name}_nonnegative`, sql`${column} >= 0`)
}

// One row per Better Auth organization: the allowance the Super-Admin grants, and the
// household's storage accounting. Reserved bytes belong to uploads not yet finished.
export const iamHouseholds = iamSchema.table(
  'households',
  {
    householdId: text('household_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    storageCapBytes: bigint('storage_cap_bytes', { mode: 'bigint' })
      .notNull()
      .default(sql`'0'`),
    enabledApps: text('enabled_apps')
      .array()
      .$type<IamApp[]>()
      .notNull()
      .$defaultFn(() => []),
    memberLimit: integer('member_limit')
      .notNull()
      .default(DEFAULT_MEMBER_LIMIT),
    usedBytes: bigint('used_bytes', { mode: 'bigint' })
      .notNull()
      .default(sql`'0'`),
    reservedBytes: bigint('reserved_bytes', { mode: 'bigint' })
      .notNull()
      .default(sql`'0'`),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    enabledAppsCheck('households', t.enabledApps),
    nonnegativeCheck('households', t.storageCapBytes),
    nonnegativeCheck('households', t.usedBytes),
    nonnegativeCheck('households', t.reservedBytes),
    check('households_member_limit_positive', sql`${t.memberLimit} >= 1`),
  ],
)

// Exactly one row. First-run setup locks it, so two parallel setup calls cannot both create
// a Super-Admin.
export const iamInstanceSettings = iamSchema.table(
  'instance_settings',
  {
    id: smallint('id').primaryKey().default(INSTANCE_SETTINGS_ID),
    setupCompletedAt: timestamp('setup_completed_at', { withTimezone: true }),
    // Billed bytes that households, shared libraries, and system storage all draw from. Null
    // means the Super-Admin has not set a limit yet.
    storageLimitBytes: bigint('storage_limit_bytes', { mode: 'bigint' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'instance_settings_single_row',
      sql`${t.id} = ${sql.raw(String(INSTANCE_SETTINGS_ID))}`,
    ),
    nonnegativeCheck('instance_settings', t.storageLimitBytes),
  ],
)

// The most an app's instance-wide shared library may hold. An app with no row has no cap.
export const iamSharedLibraryCaps = iamSchema.table(
  'shared_library_caps',
  {
    app: iamApp('app').primaryKey(),
    capBytes: bigint('cap_bytes', { mode: 'bigint' }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [nonnegativeCheck('shared_library_caps', t.capBytes)],
)

// Invites

// Single-use links from the Super-Admin that let one email address create a household with a
// preset allowance. Only the SHA-256 of the link's secret is stored.
export const iamHouseholdInvites = iamSchema.table(
  'household_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull().unique(),
    // Stored lowercased; only this address can use the invite.
    email: text('email').notNull(),
    storageCapBytes: bigint('storage_cap_bytes', { mode: 'bigint' }).notNull(),
    enabledApps: text('enabled_apps')
      .array()
      .$type<IamApp[]>()
      .notNull()
      .$defaultFn(() => []),
    memberLimit: integer('member_limit')
      .notNull()
      .default(DEFAULT_MEMBER_LIMIT),
    note: text('note').notNull().default(''),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    redeemedBy: text('redeemed_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    householdId: text('household_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    enabledAppsCheck('household_invites', t.enabledApps),
    check(
      'household_invites_token_hash_is_sha256',
      sql`${t.tokenHash} ~ ${sql.raw(`'${SECRET_HASH_PATTERN}'`)}`,
    ),
    nonnegativeCheck('household_invites', t.storageCapBytes),
    check(
      'household_invites_member_limit_positive',
      sql`${t.memberLimit} >= 1`,
    ),
    index('household_invites_email_idx').on(t.email),
  ],
)

// Uploads

// Bytes held against a household's cap while an upload is in flight. A null household means
// the instance-wide shared library, which bills no household.
export const iamUploadReservations = iamSchema.table(
  'upload_reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: text('household_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    app: iamApp('app').notNull(),
    bytes: bigint('bytes', { mode: 'bigint' }).notNull(),
    status: uploadReservationStatus('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
  },
  (t) => [
    check('upload_reservations_bytes_positive', sql`${t.bytes} > 0`),
    index('upload_reservations_pending_expiry_idx')
      .on(t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
  ],
)

// Records which household paid for each stored Gateway object and who uploaded it. The object
// ID is the primary key, so an object can be claimed only once. releasedAt marks the one-time
// refund on delete.
export const iamObjectClaims = iamSchema.table(
  'object_claims',
  {
    objectId: text('object_id').primaryKey(),
    householdId: text('household_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    // Null for objects whose uploader has since deleted their account.
    uploadedBy: text('uploaded_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    reservationId: uuid('reservation_id')
      .unique()
      .references(() => iamUploadReservations.id, { onDelete: 'set null' }),
    app: iamApp('app').notNull(),
    bytes: bigint('bytes', { mode: 'bigint' }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (t) => [
    nonnegativeCheck('object_claims', t.bytes),
    index('object_claims_household_uploader_idx').on(
      t.householdId,
      t.uploadedBy,
    ),
  ],
)

// Apple TV pairing

// Apple TV sign-in by short code. The Apple TV keeps the device secret; only its SHA-256 is
// stored. The bearer session is minted when the Apple TV claims an approved request, so no
// session token is ever stored here.
export const iamPairingRequests = iamSchema.table(
  'pairing_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    deviceSecretHash: text('device_secret_hash').notNull(),
    deviceName: text('device_name').notNull(),
    status: pairingStatus('status').notNull().default('pending'),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    requesterIp: text('requester_ip').notNull(),
    approvedBy: text('approved_by').references(() => user.id, {
      onDelete: 'cascade',
    }),
    householdId: text('household_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
  },
  (t) => [
    check(
      'pairing_requests_device_secret_hash_is_sha256',
      sql`${t.deviceSecretHash} ~ ${sql.raw(`'${SECRET_HASH_PATTERN}'`)}`,
    ),
    nonnegativeCheck('pairing_requests', t.failedAttempts),
    uniqueIndex('pairing_requests_pending_code_unique')
      .on(t.code)
      .where(sql`${t.status} = 'pending'`),
    index('pairing_requests_requester_ip_idx').on(t.requesterIp, t.createdAt),
  ],
)

// API keys

// Long-lived keys a Super-Admin creates for background tools. Only the SHA-256 of the full key
// is stored; the short id is the readable part of the key, so the Portal can tell keys apart.
// A null expiry means the key never expires.
export const iamApiKeys = iamSchema.table(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    keyHash: text('key_hash').notNull().unique(),
    shortId: text('short_id').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: apiKeyKind('kind').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (t) => [
    check(
      'api_keys_key_hash_is_sha256',
      sql`${t.keyHash} ~ ${sql.raw(`'${SECRET_HASH_PATTERN}'`)}`,
    ),
    check(
      'api_keys_short_id_is_hex',
      sql`${t.shortId} ~ ${sql.raw(`'${API_KEY_SHORT_ID_PATTERN}'`)}`,
    ),
    index('api_keys_owner_idx').on(t.ownerId),
  ],
)

// Audit trail

// One row per privileged action or sign-in event, kept forever. Ids go null when the user or
// household is deleted; the actor email snapshot keeps the row readable. A null actor means
// the server itself, such as a scheduled worker, or a failed sign-in with no matching user.
export const iamAuditEvents = iamSchema.table(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: text('actor_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    // The actor's email when the row was written, or the email typed on a failed sign-in.
    actorEmail: text('actor_email'),
    householdId: text('household_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    action: auditAction('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    before: jsonb('before').$type<Record<string, unknown>>(),
    after: jsonb('after').$type<Record<string, unknown>>(),
    // The X-Request-Id of the request that did the action, so the row links to its log lines.
    requestId: text('request_id'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('audit_events_created_at_idx').on(t.createdAt, t.id),
    index('audit_events_actor_idx').on(t.actorUserId, t.createdAt),
  ],
)

// Worker runs

// One row per finished background worker run, scheduled or manual, kept for a bounded time.
// The worker id names a registered worker; it is not a foreign key because workers live in code.
export const iamWorkerRuns = iamSchema.table(
  'worker_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workerId: text('worker_id').notNull(),
    trigger: workerRunTrigger('trigger').notNull(),
    status: workerRunStatus('status').notNull(),
    // What the run changed, or the error message when it failed.
    summary: text('summary').notNull(),
    // The Super-Admin who started a manual run. Null for scheduled runs.
    actorUserId: text('actor_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('worker_runs_worker_started_idx').on(t.workerId, t.startedAt)],
)
