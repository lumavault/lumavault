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
