import {
  startLiveStreams,
  stopLiveStreams,
  watchLive,
  type LiveStreamTiming,
} from '#/services/cinema-sources/index.js'
import { afterEach, describe, expect, it } from 'vitest'

const FAST: LiveStreamTiming = { pushMs: 10, heartbeatMs: 100, maxOpenMs: 400 }

// A stream whose state never changes.
function unchanging(
  signal: AbortSignal,
  timing: LiveStreamTiming,
): AsyncGenerator<number> {
  return watchLive(
    signal,
    () => 0,
    () => 0,
    timing,
  )
}

// Collects what a stream yields, with the time since it opened.
async function collect(
  stream: AsyncGenerator<number>,
): Promise<{ value: number; at: number }[]> {
  const opened = Date.now()
  const seen: { value: number; at: number }[] = []
  for await (const value of stream) {
    seen.push({ value, at: Date.now() - opened })
  }
  return seen
}

afterEach(() => {
  startLiveStreams()
})

describe('watchLive', () => {
  it('sends the state at once and again soon after it changes', async () => {
    let version = 0
    const signal = new AbortController()
    const stream = watchLive(
      signal.signal,
      () => version,
      () => version,
      FAST,
    )
    expect((await stream.next()).value).toBe(0)
    version = 1
    const started = Date.now()
    expect((await stream.next()).value).toBe(1)
    expect(Date.now() - started).toBeLessThan(FAST.heartbeatMs)
    signal.abort()
    expect((await stream.next()).done).toBe(true)
  })

  it('resends unchanged state as a heartbeat and closes after its lifetime', async () => {
    const seen = await collect(
      watchLive(
        new AbortController().signal,
        () => 0,
        () => 0,
        FAST,
      ),
    )
    // The opening state, then heartbeats no closer than 100 ms apart until 400 ms. Only
    // spacing is checked exactly, since a busy test runner delays timers.
    expect(seen.length).toBeGreaterThanOrEqual(2)
    expect(seen.length).toBeLessThanOrEqual(4)
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!.at - seen[i - 1]!.at).toBeGreaterThanOrEqual(
        FAST.heartbeatMs - 5,
      )
    }
  })

  it('ends when the client goes away', async () => {
    const signal = new AbortController()
    const done = collect(
      unchanging(signal.signal, { ...FAST, maxOpenMs: 60_000 }),
    )
    setTimeout(() => signal.abort(), 20)
    expect(await done).toHaveLength(1)
  })

  it('ends every open stream on stop and opens none until started again', async () => {
    const slow = { ...FAST, maxOpenMs: 60_000 }
    const signal = new AbortController().signal
    const open = [
      collect(unchanging(signal, slow)),
      collect(unchanging(signal, slow)),
    ]
    setTimeout(() => stopLiveStreams(), 20)
    const started = Date.now()
    for (const seen of await Promise.all(open)) {
      expect(seen).toHaveLength(1)
    }
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(await collect(unchanging(signal, slow))).toEqual([])
    startLiveStreams()
    const reopened = unchanging(signal, slow)
    expect((await reopened.next()).value).toBe(0)
    await reopened.return(undefined)
  })
})
