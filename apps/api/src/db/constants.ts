// Postgres schemas, one per owner, in migration order: auth first, then iam, then the media
// apps. Each schema keeps its own migrations folder and journal so parallel worktrees never
// conflict on migration history.
export const DB_SCHEMAS = ['auth', 'iam', 'photos', 'cinema', 'arcade'] as const
export type DbSchema = (typeof DB_SCHEMAS)[number]

// Matches the defaults in docker-compose.yml. Tests create throwaway databases on this server.
export const DEFAULT_TEST_DATABASE_URL =
  'postgres://lumavault:lumavault@localhost:5432/lumavault'

// Serializes concurrent startup migrations and baselining across API processes.
export const MIGRATIONS_LOCK_KEY = 0x4c554d41

// Prefix for databases created by tests, so leftovers are easy to spot and drop.
export const TEST_DATABASE_PREFIX = 'lv_test_'

// Drizzle table files live under this folder, in any subfolder.
export const SCHEMAS_DIR_NAME = 'schemas'

// Per-schema Drizzle migration folders live under apps/api/migrations/<schema>/.
export const MIGRATIONS_DIR_NAME = 'migrations'

// Tracking table written by Drizzle inside each migrated Postgres schema.
export const MIGRATIONS_TABLE = '__drizzle_migrations'

// Largest signed 32-bit integer a Postgres integer column holds.
export const MAX_PG_INT = 2_147_483_647

// Largest signed 64-bit integer a Postgres bigint column holds.
export const MAX_PG_BIGINT = 2n ** 63n - 1n

// Boot waits this long for Postgres to accept connections before the process gives up and exits.
export const DB_BOOT_WAIT_MS = 60_000

// First and largest pause between boot connection attempts; the pause doubles up to the cap.
export const DB_BOOT_RETRY_INITIAL_MS = 1_000
export const DB_BOOT_RETRY_MAX_MS = 5_000
