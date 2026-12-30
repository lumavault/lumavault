import type { ApiModule } from '#/server/modules.js'

import { refileMisnamedEpisodes, type RefileSummary } from './sweep.js'

export { planSeasonRefile, type SeasonEpisode } from './plan.js'
export { refileMisnamedEpisodes, type RefileSummary } from './sweep.js'

export const CINEMA_SOURCES_REFILE_WORKER_ID = 'cinema-sources-refile'

/** The worker's run summary for the Portal's Workers page. */
export function formatRefileSummary(summary: RefileSummary): string {
  const parts = [
    `Moved ${summary.moved.length}`,
    `deleted ${summary.deleted.length}`,
    `skipped ${summary.skipped.length}`,
  ]
  const lines = [
    ...summary.moved.map((line) => `Moved ${line}`),
    ...summary.deleted.map((line) => `Deleted ${line}`),
    ...summary.skipped.map((line) => `Skipped ${line}`),
  ]
  return [parts.join(', '), ...lines].join('. ')
}

// A one-time repair with no timer: it runs only from the Portal's Workers page. Delete this
// worker once the files a disc-order pack misfiled have been moved.
export const module: ApiModule = {
  name: 'cinema-sources-refile',
  workers: [
    {
      id: CINEMA_SOURCES_REFILE_WORKER_ID,
      name: 'Cinema misfiled episodes',
      description:
        'Moves each downloaded episode file that is named after another episode of its season to that episode, and deletes it when that episode already has a file. A one-time repair.',
      schedule: 'On demand only',
      async run(ctx, options) {
        return formatRefileSummary(
          await refileMisnamedEpisodes(ctx, options.actor),
        )
      },
    },
  ],
}
