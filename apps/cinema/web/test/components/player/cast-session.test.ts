import {
  CAST_OFF,
  parseAbilities,
  parseProgress,
  watchCast,
  type CastState,
} from '#/components/player/cast-session'
import {
  CAST_ABILITIES_ASK_INTERVAL_MS,
  CAST_ABILITIES_ASKS,
} from '#/components/player/constants'
import type { ReceiverAbilities } from '#/receiver/messages'
import { fakeCastSender } from '#test/support/fake-cast-sender'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ABILITIES: ReceiverAbilities = {
  videoCodecs: ['h264', 'hevc'],
  hdr: true,
  dolbyVision: false,
  maxWidth: 3840,
  maxHeight: 2160,
}

function watch() {
  const sender = fakeCastSender()
  const states: CastState[] = []
  const onConnectFailed = vi.fn()
  const connection = watchCast(
    sender.library,
    'CAFE1234',
    (state) => states.push(state),
    onConnectFailed,
  )
  return {
    sender,
    connection,
    onConnectFailed,
    states,
    state: () => states.at(-1)!,
  }
}

afterEach(() => {
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
})

describe('watchCast', () => {
  it('sets up Cast for the application and rejoins casts from this site', () => {
    const { sender, state, connection } = watch()

    expect(sender.context.setOptions).toHaveBeenCalledWith({
      receiverApplicationId: 'CAFE1234',
      autoJoinPolicy: 'origin_scoped',
    })
    expect(state()).toEqual({ ...CAST_OFF, available: true })
    expect(connection.session()).toBeNull()
  })

  it("opens Chrome's dialog", () => {
    const { sender, connection } = watch()

    connection.openDialog()

    expect(sender.context.requestSession).toHaveBeenCalledTimes(1)
  })

  it('connects to the TV the viewer picks and asks what it plays', () => {
    const { sender, connection, states, state } = watch()

    connection.openDialog()
    const tv = sender.pickTv('Living Room TV')

    expect(states.map((each) => each.connected)).toEqual([false, true])
    expect(state()).toEqual({
      available: true,
      connected: true,
      joined: false,
      deviceName: 'Living Room TV',
      abilities: null,
      savingKey: '',
    })
    expect(tv.sent).toEqual([{ type: 'getAbilities' }])
    expect(connection.session()).toBe(tv)
  })

  it("keeps the TV's answer", () => {
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')

    tv.receive({ type: 'abilities', abilities: ABILITIES })

    expect(state().abilities).toEqual(ABILITIES)
  })

  it('asks again each second until the TV answers', () => {
    vi.useFakeTimers()
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')

    vi.advanceTimersByTime(2 * CAST_ABILITIES_ASK_INTERVAL_MS)
    expect(tv.sent).toEqual([
      { type: 'getAbilities' },
      { type: 'getAbilities' },
      { type: 'getAbilities' },
    ])
    tv.receive({ type: 'abilities', abilities: ABILITIES })
    vi.advanceTimersByTime(10 * CAST_ABILITIES_ASK_INTERVAL_MS)

    expect(tv.sent).toHaveLength(3)
    expect(state().abilities).toEqual(ABILITIES)
  })

  it('takes a TV that never answers to play H.264 up to 1080p', () => {
    vi.useFakeTimers()
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')

    vi.advanceTimersByTime(
      (CAST_ABILITIES_ASKS - 1) * CAST_ABILITIES_ASK_INTERVAL_MS,
    )
    expect(state().abilities).toBeNull()
    vi.advanceTimersByTime(CAST_ABILITIES_ASK_INTERVAL_MS)

    expect(tv.sent).toHaveLength(CAST_ABILITIES_ASKS)
    expect(state().abilities).toEqual({
      videoCodecs: ['h264'],
      hdr: false,
      dolbyVision: false,
      maxWidth: 1920,
      maxHeight: 1080,
    })
    // A late answer still replaces the guess.
    tv.receive({ type: 'abilities', abilities: ABILITIES })
    expect(state().abilities).toEqual(ABILITIES)
  })

  it('stops asking once the cast stops', () => {
    vi.useFakeTimers()
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')

    sender.stop()
    vi.advanceTimersByTime(10 * CAST_ABILITIES_ASK_INTERVAL_MS)

    expect(tv.sent).toEqual([{ type: 'getAbilities' }])
    expect(state().abilities).toBeNull()
  })

  it('ignores messages that are not an abilities answer', () => {
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')

    tv.receiveText('not json')
    tv.receive({ type: 'somethingNew' })
    tv.receive({ type: 'abilities', abilities: { videoCodecs: 'h264' } })

    expect(state().abilities).toBeNull()
  })

  it('joins a cast that is already running and asks again', () => {
    const { sender, state } = watch()

    const tv = sender.rejoin('Bedroom TV')

    expect(state()).toMatchObject({
      connected: true,
      joined: true,
      deviceName: 'Bedroom TV',
    })
    expect(tv.sent).toEqual([{ type: 'getAbilities' }])
  })

  it('forgets the TV when the cast stops', () => {
    const { sender, connection, state } = watch()
    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'abilities', abilities: ABILITIES })

    sender.stop()

    expect(state()).toEqual({ ...CAST_OFF, available: true })
    expect(connection.session()).toBeNull()
  })

  it('drops an answer from a TV the viewer already left', () => {
    const { sender, state } = watch()
    const first = sender.pickTv('Living Room TV')
    sender.stop()
    sender.pickTv('Bedroom TV')

    first.receive({ type: 'abilities', abilities: ABILITIES })

    expect(state().abilities).toBeNull()
  })

  it('goes back to idle without a failure when the viewer closes the dialog', async () => {
    const { sender, connection, state, onConnectFailed } = watch()

    connection.openDialog()
    sender.closeDialog()
    await Promise.resolve()

    expect(state().connected).toBe(false)
    expect(onConnectFailed).not.toHaveBeenCalled()
  })

  it('stays connected when the viewer closes the dialog without stopping', async () => {
    const { sender, connection, state, onConnectFailed } = watch()
    sender.pickTv('Living Room TV')

    connection.openDialog()
    sender.closeDialog()
    await Promise.resolve()

    expect(state().connected).toBe(true)
    expect(onConnectFailed).not.toHaveBeenCalled()
  })

  it('reports a TV that does not start the receiver', () => {
    const { sender, connection, state, onConnectFailed } = watch()

    connection.openDialog()
    sender.failToStart()

    expect(state().connected).toBe(false)
    expect(onConnectFailed).toHaveBeenCalledTimes(1)
  })

  it('asks for the debug overlay when the page address carries the debug flag', () => {
    window.history.replaceState(null, '', '/watch/movie/m1?castDebug=1')
    const { sender } = watch()

    const tv = sender.pickTv('Living Room TV')

    expect(tv.sent).toEqual([
      { type: 'getAbilities' },
      { type: 'setDebug', enabled: true },
    ])
  })

  it('shows a name Google sends URI-escaped as the viewer wrote it', () => {
    const { sender, state } = watch()

    sender.pickTv('Vish%27s%20TV')
    expect(state().deviceName).toBe("Vish's TV")

    sender.stop()
    sender.pickTv('100% TV')
    expect(state().deviceName).toBe('100% TV')
  })
})

describe('the title the receiver saves watch progress for', () => {
  it('is kept once the receiver says it saves, and dropped when it stops', () => {
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')
    expect(state().savingKey).toBe('')

    tv.receive({ type: 'progress', key: 'movieId:m1', saving: true })
    expect(state().savingKey).toBe('movieId:m1')

    tv.receive({ type: 'progress', key: 'movieId:m1', saving: false })
    expect(state().savingKey).toBe('')
  })

  it('moves to the next title the receiver saves', () => {
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'progress', key: 'episodeId:e2', saving: true })

    tv.receive({ type: 'progress', key: 'episodeId:e3', saving: true })
    // A late word on the episode before changes nothing.
    tv.receive({ type: 'progress', key: 'episodeId:e2', saving: false })

    expect(state().savingKey).toBe('episodeId:e3')
  })

  it('is forgotten when the cast stops, and on a new connection', () => {
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'progress', key: 'movieId:m1', saving: true })

    sender.stop()
    expect(state().savingKey).toBe('')

    tv.receive({ type: 'progress', key: 'movieId:m1', saving: true })
    sender.rejoin('Living Room TV')
    expect(state().savingKey).toBe('')
  })
})

describe('parseProgress', () => {
  it("reads the receiver's word on a title", () => {
    expect(
      parseProgress('{"type":"progress","key":"movieId:m1","saving":true}'),
    ).toEqual({ key: 'movieId:m1', saving: true })
  })

  it.each([
    ['another message', '{"type":"abilities","abilities":{}}'],
    ['no title', '{"type":"progress","saving":true}'],
    [
      'a saving that is not yes or no',
      '{"type":"progress","key":"k","saving":1}',
    ],
    ['text that is not JSON', 'progress'],
    ['a list', '[]'],
  ])('reads nothing from %s', (_name, message) => {
    expect(parseProgress(message)).toBeNull()
  })
})

describe('parseAbilities', () => {
  it('reads a full answer', () => {
    expect(
      parseAbilities(
        JSON.stringify({ type: 'abilities', abilities: ABILITIES }),
      ),
    ).toEqual(ABILITIES)
  })

  it.each([
    ['null', 'null'],
    ['no abilities', JSON.stringify({ type: 'abilities' })],
    [
      'a codec that is not text',
      JSON.stringify({
        type: 'abilities',
        abilities: { ...ABILITIES, videoCodecs: [1] },
      }),
    ],
    [
      'a missing size',
      JSON.stringify({
        type: 'abilities',
        abilities: { ...ABILITIES, maxHeight: undefined },
      }),
    ],
  ])('refuses %s', (_name, message) => {
    expect(parseAbilities(message)).toBeNull()
  })
})
