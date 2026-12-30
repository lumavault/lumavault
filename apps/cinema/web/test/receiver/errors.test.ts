import {
  ERROR_DETAIL_MAX_LENGTH,
  ERROR_REPEAT_AFTER_MS,
} from '#/receiver/constants'
import { describeError } from '#/receiver/errors'
import { CAST_MESSAGE_NAMESPACE } from '#/receiver/messages'
import { startReceiver } from '#/receiver/receiver'
import { fakeCast } from '#test/support/fake-cast-receiver'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.useRealTimers()
})

function startedReceiver() {
  const cast = fakeCast()
  startReceiver(cast.library)
  return cast
}

// The error messages the receiver sent, oldest first, with who each went to.
function errorsSent(cast: ReturnType<typeof fakeCast>) {
  return cast.context.sendCustomMessage.mock.calls
    .filter(([, , data]) => (data as { type?: string }).type === 'error')
    .map(([namespace, senderId, data]) => ({ namespace, senderId, data }))
}

describe('telling senders why the TV failed', () => {
  it('sends every sender the code, reason and details of a load that fails', () => {
    const cast = startedReceiver()
    cast.requestLoad({ customData: { key: 'movieId:m1' } })

    cast.reportsError({
      detailedErrorCode: 905,
      reason: 'GENERIC_LOAD_ERROR',
      severity: 2,
      error: { shakaErrorData: { category: 3, code: 3016 } },
    })

    expect(errorsSent(cast)).toEqual([
      {
        namespace: CAST_MESSAGE_NAMESPACE,
        // No sender is named, which sends to all of them.
        senderId: undefined,
        data: {
          type: 'error',
          error: {
            key: 'movieId:m1',
            phase: 'loading',
            code: 905,
            reason: 'GENERIC_LOAD_ERROR',
            severity: 2,
            detail: '{"shakaErrorData":{"category":3,"code":3016}}',
          },
        },
      },
    ])
  })

  it('says a title was playing when the error comes after it loaded', () => {
    const cast = startedReceiver()
    cast.plays('episodeId:e7', 12, 1800)

    cast.reportsError({ detailedErrorCode: 301 })

    expect(errorsSent(cast).map(({ data }) => data)).toEqual([
      {
        type: 'error',
        error: { key: 'episodeId:e7', phase: 'playing', code: 301 },
      },
    ])
  })

  it('names the title asked for last, and starts each load as loading', () => {
    const cast = startedReceiver()
    cast.plays('movieId:m1', 12, 1800)
    cast.requestLoad({ customData: { key: 'movieId:m2' } })

    cast.reportsError({ detailedErrorCode: 905 })

    expect(errorsSent(cast).map(({ data }) => data)).toEqual([
      {
        type: 'error',
        error: { key: 'movieId:m2', phase: 'loading', code: 905 },
      },
    ])
  })

  it('reports a load that names no title under an empty key', () => {
    const cast = startedReceiver()
    cast.requestLoad({ contentId: 'https://example.com/other.m3u8' })

    cast.reportsError({ detailedErrorCode: 104 })

    expect(errorsSent(cast).map(({ data }) => data)).toEqual([
      { type: 'error', error: { key: '', phase: 'loading', code: 104 } },
    ])
  })

  it('reports a title that ends on an error the player never reported', () => {
    const cast = startedReceiver()
    cast.plays('movieId:m1', 12, 1800)

    cast.finishes('ERROR')

    expect(errorsSent(cast).map(({ data }) => data)).toEqual([
      {
        type: 'error',
        error: {
          key: 'movieId:m1',
          phase: 'playing',
          detail: 'The title ended on an error',
        },
      },
    ])
  })

  it('says the title ended on an error after one the player reported long before', () => {
    const cast = startedReceiver()
    cast.plays('movieId:m1', 12, 1800)
    cast.reportsError({ detailedErrorCode: 301, severity: 1 })

    cast.finishes('ERROR')

    expect(errorsSent(cast).map(({ data }) => data)).toEqual([
      {
        type: 'error',
        error: { key: 'movieId:m1', phase: 'playing', code: 301, severity: 1 },
      },
      {
        type: 'error',
        error: {
          key: 'movieId:m1',
          phase: 'playing',
          detail: 'The title ended on an error',
        },
      },
    ])
  })

  it.each(['END_OF_STREAM', 'STOPPED', 'INTERRUPTED'])(
    'says nothing when a title ends with %s',
    (reason) => {
      const cast = startedReceiver()
      cast.plays('movieId:m1', 12, 1800)

      cast.finishes(reason)

      expect(errorsSent(cast)).toEqual([])
    },
  )

  it('sends an error the player repeats only once, and again after another', () => {
    const cast = startedReceiver()
    cast.plays('movieId:m1', 12, 1800)

    cast.reportsError({ detailedErrorCode: 301, severity: 1 })
    cast.reportsError({ detailedErrorCode: 301, severity: 1 })
    cast.reportsError({ detailedErrorCode: 102, severity: 2 })
    cast.reportsError({ detailedErrorCode: 301, severity: 1 })

    expect(
      errorsSent(cast).map(
        ({ data }) => (data as { error: { code: number } }).error.code,
      ),
    ).toEqual([301, 102, 301])
  })

  it('sends an error the player keeps repeating again after a while', () => {
    vi.useFakeTimers()
    const cast = startedReceiver()
    cast.plays('movieId:m1', 12, 1800)
    cast.reportsError({ detailedErrorCode: 301, severity: 1 })

    vi.advanceTimersByTime(ERROR_REPEAT_AFTER_MS - 1)
    cast.reportsError({ detailedErrorCode: 301, severity: 1 })
    expect(errorsSent(cast)).toHaveLength(1)

    vi.advanceTimersByTime(1)
    cast.reportsError({ detailedErrorCode: 301, severity: 1 })
    expect(errorsSent(cast)).toHaveLength(2)
  })

  it('sends the same error again for a new load', () => {
    const cast = startedReceiver()
    cast.requestLoad({ customData: { key: 'movieId:m1' } })
    cast.reportsError({ detailedErrorCode: 905 })

    cast.requestLoad({ customData: { key: 'movieId:m1' } })
    cast.reportsError({ detailedErrorCode: 905 })

    expect(errorsSent(cast)).toHaveLength(2)
  })

  it('lists the error in the debug overlay', () => {
    const cast = startedReceiver()
    cast.requestLoad({ customData: { key: 'movieId:m1' } })

    cast.reportsError({ detailedErrorCode: 905 })

    expect(cast.logger.info).toHaveBeenCalledWith(
      'LumaVault',
      'error',
      '{"key":"movieId:m1","phase":"loading","code":905}',
    )
  })

  it('keeps going when the message cannot be sent', () => {
    const cast = startedReceiver()
    cast.context.sendCustomMessage.mockImplementation(() => {
      throw new Error('no channel')
    })

    expect(() => cast.reportsError({ detailedErrorCode: 905 })).not.toThrow()
  })
})

describe('describeError', () => {
  it('names a thrown error', () => {
    expect(describeError(new TypeError('no decoder'))).toBe(
      'TypeError: no decoder',
    )
  })

  it('writes an object out', () => {
    expect(describeError({ code: 4032, data: ['mp4a.40.2'] })).toBe(
      '{"code":4032,"data":["mp4a.40.2"]}',
    )
  })

  it('still describes an object that refers to itself', () => {
    const loop: { self?: unknown } = {}
    loop.self = loop

    expect(describeError(loop)).toBe('[object Object]')
  })

  it('cuts long details to a fixed length', () => {
    expect(describeError('x'.repeat(5000))).toHaveLength(
      ERROR_DETAIL_MAX_LENGTH,
    )
  })

  it.each([undefined, null])('has nothing to say of %s', (error) => {
    expect(describeError(error)).toBeUndefined()
  })
})
