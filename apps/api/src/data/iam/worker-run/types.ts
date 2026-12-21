import type { iamWorkerRuns } from '#/db/schemas/iam.js'

/** A recorded worker run. */
export type WorkerRunRow = typeof iamWorkerRuns.$inferSelect

/** What it takes to record a worker run. */
export type NewWorkerRun = Omit<typeof iamWorkerRuns.$inferInsert, 'id'>

/** How a worker has been doing lately, from its kept run history. */
export interface WorkerRunHealth {
  lastSuccessAt: Date | null
  /** Failed runs since the last successful one. */
  consecutiveFailures: number
}

/** Which worker runs a page holds. Unset fields match every run. */
export interface WorkerRunFilter {
  workerId?: string
  /** Matches part of the worker id or the run's summary, ignoring case. */
  query?: string
  /** Workers whose display name matched the query. Names live in code, not in Postgres. */
  queryWorkerIds?: string[]
  status?: WorkerRunRow['status']
  /** Runs started at or after this time. */
  since?: Date
  /** Runs started before this time. */
  until?: Date
}

/** A worker run with the email of the Super-Admin who started it, if any. */
export interface WorkerRunListItem {
  run: WorkerRunRow
  actor: { email: string } | null
}
