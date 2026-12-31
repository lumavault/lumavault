import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { CHECK_NOW_COOLDOWN_MS } from '#/data/cinema/download-job/constants.js'
import { getActiveDownloadJob } from '#/data/cinema/download-job/get-download-job.js'
import { isLookingForRelease } from '#/data/cinema/download-job/release.js'
import { pressDownloadJobCheckNow } from '#/data/cinema/download-job/update-unranked-download-job.js'
import { getMyLatestRequestedJobs } from '#/data/cinema/request/get-request.js'
import { requireCinemaAccess } from '#/routers/cinema/convert.js'
import type { ApiModule } from '#/server/modules.js'

import { sourceTargetFromWire } from './convert.js'
import { lockActiveJob } from './join-job.js'

export const module: ApiModule = {
  name: 'cinema-sources-check-now',
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.checkDownloadJobNow,
      async (req, call) => {
        const { viewer } = await requireCinemaAccess(call, ctx)
        const target = sourceTargetFromWire(req.target)
        await ctx.db.transaction(async (tx) => {
          const active = await getActiveDownloadJob(tx, target)
          // The lock keeps two presses at once from both passing the limit.
          const job = active && (await lockActiveJob(tx, active.id))
          if (!job) {
            throw new ConnectError(
              'no active download job for this title',
              Code.NotFound,
            )
          }
          if (!viewer.isSuperAdmin) {
            const [mine] = await getMyLatestRequestedJobs(tx, viewer.userId, [
              target,
            ])
            if (mine?.id !== job.id) {
              throw new ConnectError(
                'you have no request on this title',
                Code.PermissionDenied,
              )
            }
          }
          const now = new Date()
          if (!isLookingForRelease(job, now)) {
            throw new ConnectError(
              'the title is not looking for a release',
              Code.FailedPrecondition,
            )
          }
          if (
            job.checkNowPressedAt &&
            now.getTime() - job.checkNowPressedAt.getTime() <
              CHECK_NOW_COOLDOWN_MS
          ) {
            throw new ConnectError(
              'this title was checked in the last 5 minutes',
              Code.ResourceExhausted,
            )
          }
          await pressDownloadJobCheckNow(tx, job.id, now)
        })
        return {}
      },
    )
  },
}
