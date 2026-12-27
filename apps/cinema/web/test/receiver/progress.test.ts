import type { CastReceiverContext, PlayerManager } from '#/receiver/cast'
import { CAST_MESSAGE_NAMESPACE } from '#/receiver/messages'
import { postProgress, startProgressReports } from '#/receiver/progress'
import { startReceiver } from '#/receiver/receiver'
import { fakeCast } from '#test/support/fake-cast-receiver'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = 'movieId:m1'
const LINK = 'https://api.test/api/cinema/progress/movie/m1?viewer=u1&sig=a'
const NEW_LINK = 'https://api.test/api/cinema/progress/movie/m1?viewer=u1&sig=b'
// Two hours.
const LENGTH = 7200

// Lets the answers to the posts made so far arrive.
function answered() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

// A receiver whose posts go to a list instead of the network. Each is answered with the status
// set at that moment, zero standing for no answer at all.
function reporting() {
  const cast = fakeCast()
  const posts: Array<{ url: string; positionMs: number; durationMs: number }> =
    []
  const server = { status: 204 }
  const progress = startProgressReports(
    cast.library,
    cast.context as unknown as CastReceiverContext,
    cast.playerManager as unknown as PlayerManager,
    undefined,
    (url, positionMs, durationMs) => {
      posts.push({ url, positionMs, durationMs })
      return Promise.resolve(server.status)
    },
  )
  // What each sender was told about its link, oldest first.
  const told = (senderId: string) =>
    cast.context.sendCustomMessage.mock.calls
      .filter(([, to]) => to === senderId)
      .map(([, , message]) => message)
  const positions = () => posts.map((post) => post.positionMs)
  return { cast, progress, posts, positions, server, told }
}

// Ten seconds pass on the TV's clock.
function tenSeconds() {
  vi.advanceTimersByTime(10_000)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the posting rhythm', () => {
  it('posts every 10 seconds while the title plays', () => {
    const { cast, progress, posts } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)
    posts.length = 0

    cast.playsTo(609)
    vi.advanceTimersByTime(9_000)
    expect(posts).toEqual([])

    cast.playsTo(610)
    vi.advanceTimersByTime(1_000)
    cast.playsTo(620)
    tenSeconds()
    cast.playsTo(630.4)
    tenSeconds()

    expect(posts).toEqual([
      { url: LINK, positionMs: 610_000, durationMs: 7_200_000 },
      { url: LINK, positionMs: 620_000, durationMs: 7_200_000 },
      { url: LINK, positionMs: 630_400, durationMs: 7_200_000 },
    ])
  })

  it('posts once on pause and stays quiet while paused', () => {
    const { cast, progress, positions } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)

    cast.pausesAt(615)
    vi.advanceTimersByTime(60_000)

    expect(positions()).toEqual([600_000, 615_000])
  })

  it('posts again once a paused title plays on', () => {
    const { cast, progress, positions } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)
    cast.pausesAt(615)
    vi.advanceTimersByTime(60_000)

    cast.playsTo(617)
    tenSeconds()

    expect(positions()).toEqual([600_000, 615_000, 617_000])
  })

  it('posts the whole length when the title plays to its end', () => {
    const { cast, progress, posts } = reporting()
    cast.plays(KEY, 7190, LENGTH)
    progress.setLink('sender-1', KEY, LINK)

    cast.finishes()
    // Nothing more once it is over.
    vi.advanceTimersByTime(60_000)

    expect(posts.at(-1)).toEqual({
      url: LINK,
      positionMs: 7_200_000,
      durationMs: 7_200_000,
    })
    expect(posts).toHaveLength(2)
  })

  it.each(['STOPPED', 'ERROR', 'INTERRUPTED'])(
    'does not post a finish for a title that ends as %s',
    (reason) => {
      const { cast, progress, positions } = reporting()
      cast.plays(KEY, 600, LENGTH)
      progress.setLink('sender-1', KEY, LINK)

      cast.finishes(reason)
      vi.advanceTimersByTime(60_000)

      expect(positions()).toEqual([600_000])
    },
  )

  it('does not post while the TV waits for more video', () => {
    const { cast, progress, positions } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)

    cast.buffersAt(605)
    vi.advanceTimersByTime(30_000)

    expect(positions()).toEqual([600_000])
  })

  it('does not post the same position twice in a row', () => {
    const { cast, progress, positions } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)

    tenSeconds()
    cast.pausesAt(600)

    expect(positions()).toEqual([600_000])
  })
})

describe('what is never posted', () => {
  it('posts nothing without a link', () => {
    const { cast, posts } = reporting()
    cast.plays(KEY, 600, LENGTH)

    cast.playsTo(610)
    tenSeconds()
    cast.pausesAt(615)
    cast.finishes()

    expect(posts).toEqual([])
  })

  it('posts nothing at the very start of a title', () => {
    const { cast, progress, posts } = reporting()
    cast.plays(KEY, 0, LENGTH)
    progress.setLink('sender-1', KEY, LINK)

    tenSeconds()
    cast.pausesAt(0)

    expect(posts).toEqual([])
  })

  it('posts nothing for a title whose length the TV does not know', () => {
    const { cast, progress, posts } = reporting()
    cast.plays(KEY, 600, Number.NaN)
    progress.setLink('sender-1', KEY, LINK)

    cast.playsTo(610)
    tenSeconds()
    cast.pausesAt(615)
    cast.finishes()

    expect(posts).toEqual([])
  })

  it('never posts to the link of the title before', () => {
    const { cast, progress, positions } = reporting()
    cast.plays('episodeId:e2', 600, LENGTH)
    progress.setLink('sender-1', 'episodeId:e2', LINK)

    // The next episode loads, and its link has not arrived.
    cast.plays('episodeId:e3', 30, LENGTH)
    cast.playsTo(40)
    tenSeconds()
    cast.pausesAt(45)
    cast.finishes()

    expect(positions()).toEqual([600_000])
  })

  it('posts nothing for a title another sender loaded without a key', () => {
    const { cast, progress, posts } = reporting()
    progress.setLink('sender-1', KEY, LINK)
    cast.requestLoad()
    cast.finishLoad({ contentId: 'https://elsewhere.test/video.m3u8' })

    cast.playsTo(610)
    tenSeconds()

    expect(posts).toEqual([])
  })
})

describe('a quality change, which loads the same title again', () => {
  it('saves neither a zero nor a finish while the TV swaps streams', () => {
    const { cast, progress, positions } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)

    // The old stream is dropped and the TV has nothing loaded for a moment.
    cast.requestLoad()
    tenSeconds()
    cast.pausesAt(0)

    expect(positions()).toEqual([600_000])
  })

  it('posts to the link that came with the new load', () => {
    const { cast, progress, posts } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)

    cast.plays(KEY, 612, LENGTH)
    progress.setLink('sender-1', KEY, NEW_LINK)
    cast.playsTo(622)
    tenSeconds()

    expect(posts.slice(1)).toEqual([
      { url: NEW_LINK, positionMs: 612_000, durationMs: 7_200_000 },
      { url: NEW_LINK, positionMs: 622_000, durationMs: 7_200_000 },
    ])
  })

  it('uses a link that arrived before its title had loaded', () => {
    const { cast, progress, positions } = reporting()
    progress.setLink('sender-1', KEY, LINK)
    cast.plays(KEY, 600, LENGTH)

    cast.playsTo(610)
    tenSeconds()

    expect(positions()).toEqual([610_000])
  })
})

describe('telling the sender whether saving works', () => {
  it('posts at once for a title already playing and tells the sender it saves', async () => {
    const { cast, progress, positions, told } = reporting()
    cast.plays(KEY, 600, LENGTH)

    progress.setLink('sender-1', KEY, LINK)
    await answered()

    expect(positions()).toEqual([600_000])
    expect(told('sender-1')).toEqual([
      { type: 'progress', key: KEY, saving: true },
    ])
  })

  it('says it once, not after every post', async () => {
    const { cast, progress, told } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)
    await answered()

    cast.playsTo(610)
    tenSeconds()
    await answered()

    expect(told('sender-1')).toHaveLength(1)
  })

  it('tells the sender nothing until a post has been answered', async () => {
    const { cast, progress, told } = reporting()
    cast.plays(KEY, 0, LENGTH)

    progress.setLink('sender-1', KEY, LINK)
    await answered()

    expect(told('sender-1')).toEqual([])
  })

  it.each([
    ['is refused by the server', 500],
    ['is turned away by a busy proxy', 429],
    ['times out on the way', 408],
    ['gets no answer', 0],
  ])(
    'tells the sender when a post %s, and again once posts work',
    async (_name, status) => {
      const { cast, progress, positions, server, told } = reporting()
      cast.plays(KEY, 600, LENGTH)
      progress.setLink('sender-1', KEY, LINK)
      await answered()

      server.status = status
      cast.playsTo(610)
      tenSeconds()
      await answered()
      server.status = 204
      cast.playsTo(620)
      tenSeconds()
      await answered()

      expect(positions()).toEqual([600_000, 610_000, 620_000])
      expect(told('sender-1')).toEqual([
        { type: 'progress', key: KEY, saving: true },
        { type: 'progress', key: KEY, saving: false },
        { type: 'progress', key: KEY, saving: true },
      ])
    },
  )

  it.each([401, 403, 404])(
    'stops posting to a link the server answers with %s',
    async (status) => {
      const { cast, progress, positions, server, told } = reporting()
      server.status = status
      cast.plays(KEY, 600, LENGTH)
      progress.setLink('sender-1', KEY, LINK)
      await answered()

      cast.playsTo(610)
      tenSeconds()
      cast.pausesAt(615)

      expect(positions()).toEqual([600_000])
      expect(told('sender-1')).toEqual([
        { type: 'progress', key: KEY, saving: false },
      ])
    },
  )

  it('takes a new link after one has run out', async () => {
    const { cast, progress, posts, server, told } = reporting()
    server.status = 401
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)
    await answered()

    server.status = 204
    progress.setLink('sender-2', KEY, NEW_LINK)
    await answered()

    expect(posts.at(-1)).toMatchObject({ url: NEW_LINK, positionMs: 600_000 })
    expect(told('sender-2')).toEqual([
      { type: 'progress', key: KEY, saving: true },
    ])
  })

  it("tells a sender when another sender's link takes over", async () => {
    const { cast, progress, posts, told } = reporting()
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)
    await answered()

    progress.setLink('sender-2', KEY, NEW_LINK)
    await answered()
    cast.playsTo(610)
    tenSeconds()

    expect(told('sender-1')).toEqual([
      { type: 'progress', key: KEY, saving: true },
      { type: 'progress', key: KEY, saving: false },
    ])
    expect(told('sender-2')).toEqual([
      { type: 'progress', key: KEY, saving: true },
    ])
    expect(posts.at(-1)!.url).toBe(NEW_LINK)
  })

  it('carries on when the sender to tell has left', async () => {
    const { cast, progress, positions } = reporting()
    cast.context.sendCustomMessage.mockImplementation(() => {
      throw new Error('no such sender')
    })
    cast.plays(KEY, 600, LENGTH)
    progress.setLink('sender-1', KEY, LINK)
    await answered()

    cast.playsTo(610)
    tenSeconds()

    expect(positions()).toEqual([600_000, 610_000])
  })
})

describe('postProgress', () => {
  it('posts whole milliseconds as a plain text body, with no cookie', async () => {
    const fetch = vi.fn(() => Promise.resolve({ status: 204 }))
    vi.stubGlobal('fetch', fetch)

    const status = await postProgress(LINK, 61_500, 7_200_000)

    expect(status).toBe(204)
    // No content type is named: a text body then goes out as plain text, which a browser posts
    // to another address without a request ahead of it.
    expect(fetch).toHaveBeenCalledExactlyOnceWith(LINK, {
      method: 'POST',
      body: '{"positionMs":61500,"durationMs":7200000}',
      credentials: 'omit',
    })
  })

  it('answers zero when the post never got through', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    )

    expect(await postProgress(LINK, 61_500, 7_200_000)).toBe(0)
  })
})

describe('the receiver page', () => {
  it('saves progress through a link a sender hands over on the message channel', async () => {
    const fetch = vi.fn(() => Promise.resolve({ status: 204 }))
    vi.stubGlobal('fetch', fetch)
    const cast = fakeCast()
    startReceiver(cast.library)
    cast.plays(KEY, 600, LENGTH)

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', {
      type: 'setProgressLink',
      key: KEY,
      url: LINK,
    })
    await answered()

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      LINK,
      expect.objectContaining({
        body: '{"positionMs":600000,"durationMs":7200000}',
      }),
    )
    expect(cast.context.sendCustomMessage).toHaveBeenCalledExactlyOnceWith(
      CAST_MESSAGE_NAMESPACE,
      'sender-1',
      { type: 'progress', key: KEY, saving: true },
    )
    expect(cast.logger.info).toHaveBeenCalledWith(
      'LumaVault',
      'progress post',
      '204',
    )
  })

  it.each([
    ['no title', { type: 'setProgressLink', url: LINK }],
    ['an empty title', { type: 'setProgressLink', key: '', url: LINK }],
    ['no link', { type: 'setProgressLink', key: KEY }],
    [
      'a link that is not a web address',
      { type: 'setProgressLink', key: KEY, url: 'javascript:alert(1)' },
    ],
  ])('ignores a progress link message with %s', async (_name, message) => {
    const fetch = vi.fn(() => Promise.resolve({ status: 204 }))
    vi.stubGlobal('fetch', fetch)
    const cast = fakeCast()
    startReceiver(cast.library)
    cast.plays(KEY, 600, LENGTH)

    cast.send(CAST_MESSAGE_NAMESPACE, 'sender-1', message)
    await answered()

    expect(fetch).not.toHaveBeenCalled()
  })
})
