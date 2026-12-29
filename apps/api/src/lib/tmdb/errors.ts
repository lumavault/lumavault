import { ZodError } from 'zod'

import { TmdbError } from './types.js'

/**
 * True when a TMDB failure should stop a whole sweep run: a rate limit, TMDB being down, or a
 * rejected API key. A bad answer about one title is only that title's failure.
 */
export function stopsTmdbRun(err: unknown): boolean {
  if (!(err instanceof TmdbError)) {
    return false
  }
  if (err.reason === 'rate_limited') {
    return true
  }
  if (err.status === undefined) {
    return !(err.cause instanceof ZodError)
  }
  // A rejected API key fails every title alike, so it stops the run like an outage.
  return err.status >= 500 || err.status === 401 || err.status === 403
}
