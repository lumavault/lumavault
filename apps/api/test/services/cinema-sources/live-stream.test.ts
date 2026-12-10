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
    // The opening state plus one heartbeat per 100 ms within 400 ms.
    expect(seen.length).toBeGreaterThanOrEqual(3)
    expect(seen.length).toBeLessThanOrEqual(4)
    expect(seen[1]!.at).toBeGreaterThanOrEqual(FAST.heartbeatMs)
    expect(seen.at(-1)!.at).toBeLessThan(FAST.maxOpenMs + 50)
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
