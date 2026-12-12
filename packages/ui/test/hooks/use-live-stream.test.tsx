import { act, renderHook } from '@testing-library/react'
import {
  LIVE_STREAM_RETRY_MS,
  LIVE_STREAM_STALL_MS,
  useLiveStream,
} from '#hooks/use-live-stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

type Mode = 'open' | 'close' | 'fail' | 'quiet'

// A fake server: each open sends server.value once a second until it is closed, fails, or goes
// quiet, as the test sets.
function fakeServer() {
  const server = {
    value: 1,
    opens: 0,
    mode: 'open' as Mode,
    async *open(signal: AbortSignal): AsyncGenerator<number> {
      server.opens += 1
      const mode = (): Mode => server.mode
      if (mode() === 'fail') {
        throw new Error('down')
      }
      while (!signal.aborted) {
        if (mode() !== 'quiet') {
          yield server.value
        }
        await sleep(1_000, signal)
        if (mode() === 'close') {
          return
        }
        if (mode() === 'fail') {
          throw new Error('down')
        }
      }
    },
  }
  return server
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

describe('useLiveStream', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns each message and reopens at once after a clean close', async () => {
    const server = fakeServer()
    const { result } = renderHook(() => useLiveStream(server.open))
    await advance(0)
    expect(result.current).toBe(1)

    server.value = 2
    await advance(1_000)
    expect(result.current).toBe(2)

    server.mode = 'close'
    await advance(1_000)
    expect(server.opens).toBeGreaterThan(1)
    expect(result.current).toBe(2)
  })

  it('clears after a failure or a stall and retries a few seconds later', async () => {
    const server = fakeServer()
    const { result } = renderHook(() => useLiveStream(server.open))
    await advance(0)
    expect(result.current).toBe(1)

    server.mode = 'fail'
    await advance(1_000)
    expect(result.current).toBeUndefined()
    const opens = server.opens
    server.mode = 'open'
    await advance(LIVE_STREAM_RETRY_MS)
    expect(server.opens).toBe(opens + 1)
    expect(result.current).toBe(1)

    server.mode = 'quiet'
    await advance(LIVE_STREAM_STALL_MS)
    expect(result.current).toBeUndefined()
  })

  it('stays closed while open is null', async () => {
    const { result } = renderHook(() => useLiveStream<number>(null))
    await advance(LIVE_STREAM_RETRY_MS)
    expect(result.current).toBeUndefined()
  })
})
