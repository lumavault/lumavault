import type { ApiModule } from '#/server/modules.js'

import type { CinemaIngest } from './types.js'
import { createCinemaIngest } from './worker.js'

export { isIngestableVideo, isSettled, listReleases, sidecar } from './scan.js'
export { canCopyVideo, mp4Args, probeStreams } from './ffmpeg.js'
export { ingestVideo } from './ingest.js'
export { runIngestSweep } from './sweep.js'
export { createCinemaIngest } from './worker.js'
export type {
  CinemaIngest,
  CinemaIngestOptions,
  IngestRelease,
  IngestSweepSummary,
  ProbedStream,
  VideoPlan,
} from './types.js'

let ingest: CinemaIngest | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-ingest',
  start(ctx) {
    if (!ctx.config.ingestDir) {
      return
    }
    ingest = createCinemaIngest(ctx, ctx.config.ingestDir)
    ingest.start()
  },
  async stop() {
    await ingest?.stop()
    ingest = undefined
  },
}
