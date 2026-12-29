import { stopsTmdbRun, TmdbError } from '#/lib/tmdb/index.js'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

describe('stopsTmdbRun', () => {
  it('stops on a rate limit, an outage, a network failure or a rejected key', () => {
    expect(
      stopsTmdbRun(new TmdbError('rate_limited', 'slow down', { status: 429 })),
    ).toBe(true)
    expect(
      stopsTmdbRun(new TmdbError('unavailable', 'down', { status: 503 })),
    ).toBe(true)
    expect(stopsTmdbRun(new TmdbError('unavailable', 'network'))).toBe(true)
    expect(
      stopsTmdbRun(new TmdbError('unavailable', 'bad key', { status: 401 })),
    ).toBe(true)
    expect(
      stopsTmdbRun(new TmdbError('unavailable', 'bad key', { status: 403 })),
    ).toBe(true)
  })

  it("does not stop on one title's bad answer or a non-TMDB error", () => {
    const parseError = z.string().safeParse(1).error
    expect(
      stopsTmdbRun(
        new TmdbError('unavailable', 'odd payload', { cause: parseError }),
      ),
    ).toBe(false)
    expect(
      stopsTmdbRun(new TmdbError('unavailable', 'teapot', { status: 418 })),
    ).toBe(false)
    expect(stopsTmdbRun(new Error('boom'))).toBe(false)
  })
})
