import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { countUserDownloadJobEvents } from '#/data/cinema/download-job-event/get-download-job-event.js'
import type {
  DownloadJobEventKindValue,
  NewDownloadJobEvent,
} from '#/data/cinema/download-job-event/types.js'
import { getDownloadJobByIdForUpdate } from '#/data/cinema/download-job/get-download-job-by-id.js'
import { getLatestDownloadJobs } from '#/data/cinema/download-job/get-download-job.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import { requireCinemaAccess } from '#/routers/cinema/convert.js'
import type { ApiModule } from '#/server/modules.js'

import { MAX_PLAYBACK_EVENTS_PER_VIEWER } from './constants.js'
import {
  noRelayPlaybackError,
  playbackReportLimitError,
  sourceTargetFromWire,
} from './convert.js'

const PLAYBACK_EVENT_KINDS: DownloadJobEventKindValue[] = [
  'first_frame',
  'buffering',
]

export const module: ApiModule = {
  name: 'cinema-sources-playback-report',
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.reportPlayNowPlayback,
      async (req, call) => {
        // Same rule as the relay: anyone who can request the title may watch its relay job.
        const { viewer } = await requireCinemaAccess(call, ctx)
        const target = sourceTargetFromWire(req.target)
        const [latest] = await getLatestDownloadJobs(ctx.db, [target])
        // A report sent on leaving may arrive after the relay dropped the file, so any Play now
        // or Wait for quality job that ever served counts.
        if (!latest || !isRelayMode(latest.mode) || !latest.servingStartedAt) {
          throw noRelayPlaybackError()
        }
        const jobId = latest.id
        const events: NewDownloadJobEvent[] = []
        if (req.firstFrameMs !== undefined) {
          events.push({
            jobId,
            kind: 'first_frame',
            details: { firstFrameMs: req.firstFrameMs },
            userId: viewer.userId,
          })
        }
        for (const spell of req.buffering) {
          events.push({
            jobId,
            kind: 'buffering',
            details: { spell },
            userId: viewer.userId,
          })
        }
        if (events.length === 0) {
          return {}
        }
        await ctx.db.transaction(async (tx) => {
          // The job lock keeps parallel reports from counting the same free slots.
          if (!(await getDownloadJobByIdForUpdate(tx, jobId))) {
            throw noRelayPlaybackError()
          }
          const stored = await countUserDownloadJobEvents(
            tx,
            jobId,
            viewer.userId,
            PLAYBACK_EVENT_KINDS,
          )
          const room = MAX_PLAYBACK_EVENTS_PER_VIEWER - stored
          if (room <= 0) {
            throw playbackReportLimitError()
          }
          await createDownloadJobEvents(tx, events.slice(0, room))
        })
        return {}
      },
    )
  },
}
