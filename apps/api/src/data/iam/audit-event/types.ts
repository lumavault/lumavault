import type { iamAuditEvents } from '#/db/schemas/iam.js'

/** An audit row. */
export type AuditEvent = typeof iamAuditEvents.$inferSelect

/** What it takes to write an audit row. */
export type NewAuditEvent = Omit<
  typeof iamAuditEvents.$inferInsert,
  'id' | 'createdAt'
>

/** One of the audited action kinds. */
export type AuditAction = AuditEvent['action']

/** Which audit rows a page holds. Unset fields match every row. */
export interface AuditEventFilter {
  /** Matches part of the actor email or the household name, ignoring case. */
  query?: string
  householdId?: string
  action?: AuditAction
  /** Rows created at or after this time. */
  since?: Date
  /** Rows created before this time. */
  until?: Date
}

/** An audit row with the current name of its household, if it still exists. */
export interface AuditEventListItem {
  event: AuditEvent
  household: { name: string } | null
}
