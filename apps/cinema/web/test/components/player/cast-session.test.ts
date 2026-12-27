import {
  CAST_OFF,
  watchCast,
  type CastState,
} from '#/components/player/cast-session'
import {
  CAST_ABILITIES_ASKS,
  CAST_ASK_INTERVAL_MS,
  CAST_DEBUG_ASKS,
} from '#/components/player/constants'
import {
  CAST_MESSAGE_NAMESPACE,
  type ReceiverAbilities,
  type ReceiverError,
} from '#/receiver/messages'
import { startReceiver } from '#/receiver/receiver'
import { fakeCast } from '#test/support/fake-cast-receiver'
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
  const onTvError = vi.fn<(error: ReceiverError) => void>()
  const connection = watchCast(
    sender.library,
    'CAFE1234',
    (state) => states.push(state),
    onConnectFailed,
    onTvError,
  )
  return {
    sender,
    connection,
    onConnectFailed,
    onTvError,
    states,
    state: () => states.at(-1)!,
  }
}

const ABILITIES_TEXT =
  '{"videoCodecs":["h264","hevc"],"hdr":true,"dolbyVision":false,"maxWidth":3840,"maxHeight":2160}'

const debugAsks = (tv: { sent: unknown[] }) =>
  tv.sent.filter((message) => (message as { type: string }).type === 'setDebug')

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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

    vi.advanceTimersByTime(2 * CAST_ASK_INTERVAL_MS)
    expect(tv.sent).toEqual([
      { type: 'getAbilities' },
      { type: 'getAbilities' },
      { type: 'getAbilities' },
    ])
    tv.receive({ type: 'abilities', abilities: ABILITIES })
    vi.advanceTimersByTime(10 * CAST_ASK_INTERVAL_MS)

    expect(tv.sent).toHaveLength(3)
    expect(state().abilities).toEqual(ABILITIES)
  })

  it('takes a TV that never answers to play H.264 up to 1080p', () => {
    vi.useFakeTimers()
    const { sender, state } = watch()
    const tv = sender.pickTv('Living Room TV')

    vi.advanceTimersByTime((CAST_ABILITIES_ASKS - 1) * CAST_ASK_INTERVAL_MS)
    expect(state().abilities).toBeNull()
    vi.advanceTimersByTime(CAST_ASK_INTERVAL_MS)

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
    vi.advanceTimersByTime(10 * CAST_ASK_INTERVAL_MS)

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

describe('what the browser console says of the TV', () => {
  it("lists the TV's abilities once they arrive", () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { sender } = watch()
    const tv = sender.pickTv('Living Room TV')
    expect(info).not.toHaveBeenCalled()

    tv.receive({ type: 'abilities', abilities: ABILITIES })

    expect(info).toHaveBeenCalledExactlyOnceWith(
      `[cast] Living Room TV plays ${ABILITIES_TEXT}`,
    )
  })

  it('lists an answer the TV repeats only once', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { sender } = watch()
    const tv = sender.pickTv('Living Room TV')

    tv.receive({ type: 'abilities', abilities: ABILITIES })
    tv.receive({ type: 'abilities', abilities: ABILITIES })

    expect(info).toHaveBeenCalledOnce()
  })

  it('says when the TV never answered, and what it is then taken to play', () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { sender } = watch()
    const tv = sender.pickTv('Living Room TV')

    vi.advanceTimersByTime(CAST_ABILITIES_ASKS * CAST_ASK_INTERVAL_MS)

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[cast] Living Room TV did not say what it plays after 5 asks, so it is taken to play {"videoCodecs":["h264"],"hdr":false,"dolbyVision":false,"maxWidth":1920,"maxHeight":1080}',
    )
    // A late answer is still listed.
    tv.receive({ type: 'abilities', abilities: ABILITIES })
    expect(info).toHaveBeenCalledExactlyOnceWith(
      `[cast] Living Room TV plays ${ABILITIES_TEXT}`,
    )
  })

  it('lists each error the TV reports with all its details, and passes it on', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sender, onTvError } = watch()
    const tv = sender.pickTv('Living Room TV')
    const error: ReceiverError = {
      key: 'movieId:m1',
      phase: 'loading',
      code: 905,
      reason: 'GENERIC_LOAD_ERROR',
      severity: 2,
      detail: 'no decoder',
    }

    tv.receive({ type: 'error', error })

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[cast] Living Room TV reported an error: {"key":"movieId:m1","phase":"loading","code":905,"reason":"GENERIC_LOAD_ERROR","severity":2,"detail":"no decoder"}',
    )
    expect(onTvError).toHaveBeenCalledExactlyOnceWith(error)
  })

  it('passes on no error from a TV the viewer has left', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sender, onTvError } = watch()
    const tv = sender.pickTv('Living Room TV')
    sender.stop()

    tv.receive({
      type: 'error',
      error: { key: 'movieId:m1', phase: 'loading', code: 905 },
    })

    expect(onTvError).not.toHaveBeenCalled()
  })
})

describe('the debug switch', () => {
  function watchWithDebug() {
    vi.useFakeTimers()
    window.history.replaceState(null, '', '/watch/movie/m1?castDebug=1')
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const watched = watch()
    const tv = watched.sender.pickTv('Living Room TV')
    // The abilities question has its own asks, which end here.
    tv.receive({ type: 'abilities', abilities: ABILITIES })
    info.mockClear()
    return { ...watched, tv, info, warn }
  }

  it('is sent again each second until the receiver answers', () => {
    const { tv, info } = watchWithDebug()

    vi.advanceTimersByTime(2 * CAST_ASK_INTERVAL_MS)
    expect(debugAsks(tv)).toHaveLength(3)
    tv.receive({ type: 'debug', enabled: true })
    vi.advanceTimersByTime(20 * CAST_ASK_INTERVAL_MS)

    expect(debugAsks(tv)).toHaveLength(3)
    expect(info).toHaveBeenCalledExactlyOnceWith(
      '[cast] Living Room TV turned its debug overlay on',
    )
  })

  it('is sent again while the TV says it cannot show the overlay yet', () => {
    const { tv, info, warn } = watchWithDebug()

    tv.receive({ type: 'debug', enabled: true, problem: 'not ready' })
    vi.advanceTimersByTime(CAST_ASK_INTERVAL_MS)
    expect(debugAsks(tv)).toHaveLength(2)
    tv.receive({ type: 'debug', enabled: true })
    vi.advanceTimersByTime(20 * CAST_ASK_INTERVAL_MS)

    expect(debugAsks(tv)).toHaveLength(2)
    expect(info).toHaveBeenCalledOnce()
    expect(warn).not.toHaveBeenCalled()
  })

  it('is given up on after ten sends, with what the TV last said', () => {
    const { tv, warn } = watchWithDebug()
    tv.receive({
      type: 'debug',
      enabled: true,
      problem: "Google's debug script did not load on the TV",
    })

    vi.advanceTimersByTime(20 * CAST_ASK_INTERVAL_MS)

    expect(debugAsks(tv)).toHaveLength(CAST_DEBUG_ASKS)
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[cast] no debug overlay on Living Room TV after 10 asks: Google's debug script did not load on the TV",
    )
  })

  it('says so when the TV never answers it', () => {
    const { warn } = watchWithDebug()

    vi.advanceTimersByTime(CAST_DEBUG_ASKS * CAST_ASK_INTERVAL_MS)

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[cast] no debug overlay on Living Room TV after 10 asks: the TV did not answer',
    )
  })

  it('is not sent again once the cast stops', () => {
    const { sender, tv, warn } = watchWithDebug()

    sender.stop()
    vi.advanceTimersByTime(20 * CAST_ASK_INTERVAL_MS)

    expect(debugAsks(tv)).toHaveLength(1)
    expect(warn).not.toHaveBeenCalled()
  })

  it('is not sent at all without the debug flag', () => {
    vi.useFakeTimers()
    const { sender } = watch()
    const tv = sender.pickTv('Living Room TV')

    vi.advanceTimersByTime(20 * CAST_ASK_INTERVAL_MS)

    expect(debugAsks(tv)).toEqual([])
  })

  it('reaches a receiver that starts listening late, which turns its overlay on', () => {
    vi.useFakeTimers()
    window.history.replaceState(null, '', '/watch/movie/m1?castDebug=1')
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { sender } = watch()
    const tv = sender.pickTv('Living Room TV')
    // The real receiver page on a stand-in TV. What the page sends reaches it only once it
    // listens, and what was sent before that is lost.
    const receiver = fakeCast()
    receiver.context.sendCustomMessage.mockImplementation(
      (_namespace, _senderId, data) => tv.receive(data),
    )
    let heard = 0
    const deliver = (listening: boolean) => {
      const fresh = tv.sent.slice(heard)
      heard = tv.sent.length
      if (!listening) return
      for (const message of fresh) {
        receiver.send(CAST_MESSAGE_NAMESPACE, 'sender-1', message)
      }
    }

    deliver(false)
    vi.advanceTimersByTime(CAST_ASK_INTERVAL_MS)
    deliver(false)
    expect(receiver.logger.showDebugLogs).not.toHaveBeenCalled()

    startReceiver(receiver.library)
    vi.advanceTimersByTime(CAST_ASK_INTERVAL_MS)
    deliver(true)

    expect(receiver.logger.setEnabled).toHaveBeenLastCalledWith(true)
    expect(receiver.logger.showDebugLogs).toHaveBeenLastCalledWith(true)
    // The receiver answered, so the page stops sending.
    const sent = tv.sent.length
    vi.advanceTimersByTime(20 * CAST_ASK_INTERVAL_MS)
    expect(tv.sent).toHaveLength(sent)
  })
})
