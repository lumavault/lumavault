import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  IamService,
  WorkerRunStatus,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { getAuditEventPage } from '#/data/iam/audit-event/get-audit-event.js'
import { getWorkerRunPage } from '#/data/iam/worker-run/get-worker-run.js'
import type { WorkerRunFilter } from '#/data/iam/worker-run/types.js'
import { requireSuperAdmin } from '#/guards.js'
import { paged } from '#/lib/paging.js'
import type { ApiModule } from '#/server/modules.js'

import {
  auditActionFromWire,
  auditEventToWire,
  workerRunEntryToWire,
} from './convert.js'

function dateOf(ts: Timestamp | undefined): Date | undefined {
  return ts ? timestampDate(ts) : undefined
}

const STATUS_FROM_WIRE: Record<WorkerRunStatus, WorkerRunFilter['status']> = {
  [WorkerRunStatus.UNSPECIFIED]: undefined,
  [WorkerRunStatus.SUCCEEDED]: 'succeeded',
  [WorkerRunStatus.FAILED]: 'failed',
}

// Read-only views of what happened on the instance, for the server owner only.
export const module: ApiModule = {
  name: 'iam-activity',
  rpc(router, ctx) {
    router.rpc(IamService.method.listAuditEvents, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const filter = {
        query: req.query.trim() || undefined,
        householdId: req.householdId || undefined,
        action: auditActionFromWire(req.action),
        since: dateOf(req.since),
        until: dateOf(req.until),
      }
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) =>
          getAuditEventPage(ctx.db, { ...filter, after, limit }),
        (r) => ({ createdAt: r.event.createdAt, id: r.event.id }),
      )
      return { events: rows.map(auditEventToWire), nextPageToken }
    })

    router.rpc(IamService.method.listWorkerRuns, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      if (!Object.hasOwn(STATUS_FROM_WIRE, req.status)) {
        throw new ConnectError(
          'status is not a known value',
          Code.InvalidArgument,
        )
      }
      const query = req.query.trim() || undefined
      const lowered = query?.toLowerCase()
      const filter = {
        workerId: req.workerId || undefined,
        query,
        queryWorkerIds: lowered
          ? [...ctx.workers.names()]
              .filter(([, name]) => name.toLowerCase().includes(lowered))
              .map(([id]) => id)
          : undefined,
        status: STATUS_FROM_WIRE[req.status],
        since: dateOf(req.since),
        until: dateOf(req.until),
      }
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) => getWorkerRunPage(ctx.db, { ...filter, after, limit }),
        (r) => ({ createdAt: r.run.startedAt, id: r.run.id }),
      )
      return { runs: rows.map(workerRunEntryToWire), nextPageToken }
    })
  },
}
