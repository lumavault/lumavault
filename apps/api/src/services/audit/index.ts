import type { ContextValues } from '@connectrpc/connect'
import { UNKNOWN_CLIENT_IP } from '#/constants.js'
import { createAuditEvent } from '#/data/iam/audit-event/create-audit-event.js'
import type { AuditAction } from '#/data/iam/audit-event/types.js'
import type { DbOrTx } from '#/db/index.js'
import { currentRequestId, log } from '#/lib/logger.js'
import type { Viewer } from '#/server/context.js'
import { clientIpKey, requestKey } from '#/server/request.js'

/** Who did an audited action and from where. All null for the server itself. */
export interface AuditActor {
  actorUserId: string | null
  actorEmail: string | null
  ip: string | null
  userAgent: string | null
}

/** The server acting on its own, such as a scheduled worker. */
export const SYSTEM_ACTOR: AuditActor = {
  actorUserId: null,
  actorEmail: null,
  ip: null,
  userAgent: null,
}

/** One audited action. before and after hold plain values; bigints and dates are converted. */
export interface AuditEntry {
  action: AuditAction
  householdId?: string | null
  targetType?: string
  targetId?: string
  before?: Record<string, unknown>
  after?: Record<string, unknown>
}

/** The actor behind an RPC: the signed-in user, plus the caller's address and user agent. */
export function auditActor(
  values: ContextValues,
  user: Pick<Viewer, 'userId' | 'email'>,
): AuditActor {
  const ip = values.get(clientIpKey)
  return {
    actorUserId: user.userId,
    actorEmail: user.email,
    ip: ip === UNKNOWN_CLIENT_IP ? null : ip,
    userAgent: values.get(requestKey)?.headers.get('user-agent') ?? null,
  }
}

/** Writes the audit row for entry. Pass the action's tx so both commit together. */
export async function recordAudit(
  db: DbOrTx,
  actor: AuditActor,
  entry: AuditEntry,
): Promise<void> {
  await createAuditEvent(db, {
    ...actor,
    action: entry.action,
    householdId: entry.householdId ?? null,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    // Links the row to the request's log lines. Null for work outside a request.
    requestId: currentRequestId() ?? null,
    before: entry.before ? toJson(entry.before) : null,
    after: entry.after ? toJson(entry.after) : null,
  })
}

/**
 * Writes the audit row for an action that already committed elsewhere, such as through Better
 * Auth or the Gateway. A failed write is logged, not thrown, so the caller still sees its
 * action succeed.
 */
export async function recordAuditAfter(
  db: DbOrTx,
  actor: AuditActor,
  entry: AuditEntry,
): Promise<void> {
  try {
    await recordAudit(db, actor, entry)
  } catch (err) {
    log().error({ err, action: entry.action }, 'audit row failed to write')
  }
}

// jsonb cannot hold bigints, so byte counts are stored as decimal strings.
function toJson(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
  ) as Record<string, unknown>
}
