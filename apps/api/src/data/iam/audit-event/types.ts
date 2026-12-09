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
