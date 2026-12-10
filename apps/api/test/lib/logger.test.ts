import {
  addRequestLogFields,
  adoptRequestId,
  createLogThrottle,
  currentRequestId,
  log,
  rootLogger,
  runInRequestScope,
} from '#/lib/logger.js'
import { captureLogs } from '#test/support/logs.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('request scope', () => {
  it('uses the root logger outside a request', () => {
    expect(log()).toBe(rootLogger)
    expect(currentRequestId()).toBeUndefined()
  })

  it('tags lines with the request id, added fields, and an adopted id written once', async () => {
    const logs = captureLogs()
    await runInRequestScope('first', async () => {
      log().warn('a')
      addRequestLogFields({ user_id: 'u1', household_id: 'h1' })
      await Promise.resolve()
      log().warn('b')
      adoptRequestId('second')
      log().warn('c')
      expect(currentRequestId()).toBe('second')
    })
    log().warn('outside')

    const lines = logs.lines('warn')
    expect(lines.map((l) => l.request_id)).toEqual([
      'first',
      'first',
      'second',
      undefined,
    ])
    expect(lines[2]).toMatchObject({ user_id: 'u1', household_id: 'h1' })
    // A swapped id must replace the old one, not sit beside it.
    expect(logs.raw()[2]!.match(/"request_id"/g)).toHaveLength(1)
  })
})

describe('createLogThrottle', () => {
  it('lets one line per key through each interval and counts the rest', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const allow = createLogThrottle(1_000)
    expect(allow('a')).toBe(0)
    expect(allow('a')).toBeNull()
    expect(allow('a')).toBeNull()
    expect(allow('b')).toBe(0)
    vi.advanceTimersByTime(1_000)
    expect(allow('a')).toBe(2)
    expect(allow('a')).toBeNull()
  })
})
