import type { ApiModule } from '#/server/modules.js'

import { createCinemaMatcher } from './matcher.js'
import { matchUnmatchedMediaFiles } from './sweep.js'
import type { CinemaMatcher, MatchSweepSummary } from './types.js'

export const CINEMA_MATCHER_WORKER_ID = 'cinema-matcher'

export {
  MATCH_BATCH_SIZE,
  MATCH_INTERVAL_MS,
  UNCERTAIN_RETRY_MS,
} from './constants.js'
export { createCinemaMatcher } from './matcher.js'
export { matchUnmatchedMediaFiles } from './sweep.js'
export type {
  CinemaMatcher,
  CinemaMatcherOptions,
  MatchRunOptions,
  MatchSweepOptions,
  MatchSweepSummary,
  ParsedMediaFilename,
} from './types.js'
export { parseMediaFilename, pickConfidentCatalogHit } from './utils.js'

let matcher: CinemaMatcher | undefined

function formatMatchSummary(summary: MatchSweepSummary): string {
  if (
    summary.matched === 0 &&
    summary.skipped === 0 &&
    !summary.stoppedByCatalogError
  ) {
    return 'No unmatched files'
  }
  const base = `Matched ${summary.matched}, skipped ${summary.skipped}`
  return summary.stoppedByCatalogError
    ? `${base} (stopped on TMDB error)`
    : base
}

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-matcher',
  start(ctx) {
    matcher = createCinemaMatcher(ctx, {
      scheduledRun: () =>
        ctx.workers.runScheduled(ctx, CINEMA_MATCHER_WORKER_ID),
    })
    matcher.start()
  },
  async stop() {
    await matcher?.stop()
    matcher = undefined
  },
  workers: [
    {
      id: CINEMA_MATCHER_WORKER_ID,
      name: 'Cinema auto-matcher',
      description:
        'Matches unmatched Cinema media files against TMDB. A manual run skips the 15-minute wait for uncertain files and the backoff for files that keep failing.',
      schedule: 'Every 30 seconds (15m retry backoff)',
      async run(ctx, { trigger }) {
        const summary = matcher
          ? await matcher.runOnce({
              bypassBackoff: trigger === 'manual',
            })
          : await matchUnmatchedMediaFiles(ctx)
        return formatMatchSummary(summary)
      },
    },
  ],
}
