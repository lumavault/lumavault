// Postgres error codes the API reacts to. node-postgres errors arrive as the cause of a
// Drizzle error.
const INVALID_TEXT_REPRESENTATION = '22P02'
const FOREIGN_KEY_VIOLATION = '23503'
const UNIQUE_VIOLATION = '23505'
const DUPLICATE_TABLE = '42P07'
const DUPLICATE_OBJECT = '42710'
// Raised when statement_timeout fires or a query is cancelled.
const QUERY_CANCELED = '57014'

// Codes that mean Postgres is starting, stopping, or unreachable, so a later attempt may work.
const POSTGRES_NOT_READY_CODES = new Set([
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
])

// node-postgres throws this without a code when the server closes the socket mid-handshake.
const CONNECTION_TERMINATED_MESSAGE = 'Connection terminated'

export function pgErrorCode(err: unknown): string | undefined {
  return (
    (err as { cause?: { code?: string } }).cause?.code ??
    (err as { code?: string }).code
  )
}

export function pgErrorConstraint(err: unknown): string | undefined {
  return (
    (err as { cause?: { constraint?: string } }).cause?.constraint ??
    (err as { constraint?: string }).constraint
  )
}

/** True when err means Postgres is not up yet or is restarting, not that the request is wrong. */
export function isPostgresNotReady(err: unknown): boolean {
  const code = pgErrorCode(err)
  if (code !== undefined) {
    return POSTGRES_NOT_READY_CODES.has(code)
  }
  return [err, (err as { cause?: unknown }).cause].some(
    (e) =>
      e instanceof Error && e.message.startsWith(CONNECTION_TERMINATED_MESSAGE),
  )
}

/** True when Postgres cancelled the query, usually because it ran past statement_timeout. */
export function isQueryCanceled(err: unknown): boolean {
  return pgErrorCode(err) === QUERY_CANCELED
}

export function isUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === UNIQUE_VIOLATION
}

/** True when Postgres rejected DDL because a table, type, or constraint already exists. */
export function isDuplicateSchemaObject(err: unknown): boolean {
  const code = pgErrorCode(err)
  return code === DUPLICATE_TABLE || code === DUPLICATE_OBJECT
}

/** True when err is a Postgres foreign key violation, optionally scoped to specific constraints. */
export function isForeignKeyViolation(
  err: unknown,
  constraints?: ReadonlySet<string>,
): boolean {
  if (pgErrorCode(err) !== FOREIGN_KEY_VIOLATION) {
    return false
  }
  if (!constraints) {
    return true
  }
  const constraint = pgErrorConstraint(err)
  return constraint !== undefined && constraints.has(constraint)
}

/** For a lookup by an ID column of type uuid: a malformed ID finds nothing instead of failing. */
export function noRowsOnBadUuid(err: unknown): never[] {
  if (pgErrorCode(err) === INVALID_TEXT_REPRESENTATION) {
    return []
  }
  throw err
}
