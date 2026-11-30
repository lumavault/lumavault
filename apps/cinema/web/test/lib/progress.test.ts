import { create } from '@bufbuild/protobuf'
import { WatchProgressSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { progressFraction } from '#/lib/progress'
import { describe, expect, it } from 'vitest'

function progress(positionMs: bigint, durationMs: bigint, finished = false) {
  return create(WatchProgressSchema, { positionMs, durationMs, finished })
}

describe('progressFraction', () => {
  it('is zero with no progress or no duration', () => {
    expect(progressFraction(undefined)).toBe(0)
    expect(progressFraction(progress(5_000n, 0n))).toBe(0)
  })

  it('is the share watched, capped at one', () => {
    expect(progressFraction(progress(30_000n, 120_000n))).toBe(0.25)
    expect(progressFraction(progress(200_000n, 120_000n))).toBe(1)
  })

  it('counts finished items as fully watched', () => {
    expect(progressFraction(progress(0n, 120_000n, true))).toBe(1)
  })
})
