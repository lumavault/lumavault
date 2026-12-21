// Puts a viewer's request on a title's active job, queueing the job when there is none. Shared
// by RequestTitle and the next-episode queueing that follows playback.
import { Code, ConnectError } from '@connectrpc/connect'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { createDownloadJobIfNoneActive } from '#/data/cinema/download-job/create-download-job.js'
import { getDownloadJobByIdForUpdate } from '#/data/cinema/download-job/get-download-job-by-id.js'
import { getActiveDownloadJob } from '#/data/cinema/download-job/get-download-job.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import {
  raiseDownloadJobPriority,
  raiseDownloadJobToRelayMode,
} from '#/data/cinema/download-job/update-download-job.js'
import { createOrRaiseRequest } from '#/data/cinema/request/create-request.js'
import type { DbOrTx } from '#/db/index.js'

import { requestModeToWire, requestPriorityToWire } from './convert.js'
import type { PlannedJob } from './request-plan.js'

/**
 * Locks an active job, so a join and a cancel never interleave. Null when the job finished or
 * was cancelled since it was read.
 */
export async function lockActiveJob(
  tx: DbOrTx,
  jobId: string,
): Promise<DownloadJobRow | null> {
  const row = await getDownloadJobByIdForUpdate(tx, jobId)
  return row?.status === 'queued' || row?.status === 'downloading' ? row : null
}

/**
 * Joins the title's active job or queues one, then records the request and logs it on the job.
 * When the active job finishes between the insert and the read, the second pass queues a new
 * one. A Play now or Wait for quality request makes a joined When ready job that mode; a job
 * already in a relay mode keeps it, and the viewer watches what it serves. The returned row
 * reflects that.
 */
export async function joinOrQueueJob(
  tx: DbOrTx,
  userId: string,
  job: PlannedJob,
): Promise<DownloadJobRow> {
  for (let pass = 0; pass < 2; pass++) {
    const created = await createDownloadJobIfNoneActive(tx, job)
    const found = created ? null : await getActiveDownloadJob(tx, job.target)
    const row = created ?? (found && (await lockActiveJob(tx, found.id)))
    if (row) {
      await raiseDownloadJobPriority(tx, row.id, job.priority)
      const raised = isRelayMode(job.mode)
        ? await raiseDownloadJobToRelayMode(tx, row.id, job.mode)
        : null
      await createOrRaiseRequest(tx, {
        userId,
        jobId: row.id,
        priority: job.priority,
        mode: job.mode,
        autoQueued: job.autoQueued,
      })
      await createDownloadJobEvents(tx, [
        {
          jobId: row.id,
          kind: created ? 'requested' : 'joined',
          details: {
            mode: requestModeToWire(job.mode),
            priority: requestPriorityToWire(job.priority),
          },
          userId,
        },
      ])
      return raised ?? row
    }
  }
  throw new ConnectError('could not queue the title, try again', Code.Aborted)
}
