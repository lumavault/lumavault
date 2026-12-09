import type { DiskUsage } from '#/lib/storage-gateway.js'
import { createContactClock, diskProblem } from '#/services/status/index.js'
import { describe, expect, it } from 'vitest'

const GB = 1_000_000_000n

function usage(freeGb: bigint): DiskUsage {
  return {
    totalBytes: 1000n * GB,
    freeBytes: freeGb * GB,
    lumavaultBytes: 0n,
    reserveBytes: 50n * GB,
    measuredAt: new Date(0),
  }
}

describe('diskProblem', () => {
  // Warning level: 50 GB reserve plus 10% of 1000 GB is 150 GB.
  it('is fine at or above the reserve plus 10% of the disk', () => {
    expect(diskProblem(usage(150n))).toBeNull()
    expect(diskProblem(usage(900n))).toBeNull()
  })

  it('explains free space below the warning level', () => {
    expect(diskProblem(usage(149n))).toBe(
      'free space 149.0 GB is below the warning level 150.0 GB ' +
        '(reserve 50.0 GB plus 10% of 1000.0 GB)',
    )
  })
})

describe('createContactClock', () => {
  it('gives a fresh clock a full window, then reports silence', () => {
    let now = 0
    const clock = createContactClock(() => now, 15 * 60_000)
    now = 15 * 60_000
    expect(clock.problem()).toBeNull()
    now += 1
    expect(clock.problem()).toBe(
      'no contact from the downloader for 15 minutes',
    )
  })

  it('restarts the window on each contact', () => {
    let now = 0
    const clock = createContactClock(() => now, 15 * 60_000)
    now = 20 * 60_000
    expect(clock.problem()).not.toBeNull()
    clock.record()
    now += 15 * 60_000
    expect(clock.problem()).toBeNull()
  })
})
