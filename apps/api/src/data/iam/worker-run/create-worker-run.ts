import type { DbOrTx } from '#/db/index.js'
import { iamWorkerRuns } from '#/db/schemas/iam.js'

import type { NewWorkerRun, WorkerRunRow } from './types.js'

/** Records one finished worker run. */
export async function createWorkerRun(
  db: DbOrTx,
  run: NewWorkerRun,
): Promise<WorkerRunRow> {
  const [row] = await db.insert(iamWorkerRuns).values(run).returning()
  return row!
}
