import type { ApiModule } from '#/server/modules.js'

import { createCinemaMatcher } from './matcher.js'
import type { CinemaMatcher } from './types.js'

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
  MatchSweepOptions,
  MatchSweepSummary,
  ParsedMediaFilename,
} from './types.js'
export { parseMediaFilename, pickConfidentCatalogHit } from './utils.js'

let matcher: CinemaMatcher | undefined

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-matcher',
  start(ctx) {
    matcher = createCinemaMatcher(ctx)
    matcher.start()
  },
  async stop() {
    await matcher?.stop()
    matcher = undefined
  },
}
