import {
  castFailureText,
  forgetCastFailure,
  noteLoadRefused,
  noteTvError,
  showCastFailure,
} from '#/components/player/cast-failure'
import {
  CAST_FAILURE_LATE_MS,
  CAST_FAILURE_WINDOW_MS,
} from '#/components/player/constants'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const shown = () => vi.mocked(toast.error).mock.calls.map(([text]) => text)

// What was heard and shown is kept for the whole page, so each test starts long after the last.
let now = Date.now()

beforeEach(() => {
  now += 10 * CAST_FAILURE_WINDOW_MS
  vi.useFakeTimers({ now })
})

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(toast.error).mockClear()
})

describe('castFailureText', () => {
  it('keeps the sentence and adds the codes', () => {
    expect(castFailureText('Den TV', [])).toBe("Den TV can't play this title")
    expect(castFailureText('Den TV', ['905'])).toBe(
      "Den TV can't play this title (error 905)",
    )
    expect(castFailureText('Den TV', ['301', '905'])).toBe(
      "Den TV can't play this title (errors 301, 905)",
    )
  })
})

describe('showCastFailure', () => {
  it("shows the TV's code heard just before the failure", () => {
    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905 })

    showCastFailure('movieId:m1', 'Den TV')

    expect(shown()).toEqual(["Den TV can't play this title (error 905)"])
  })

  it('adds a code heard just after the failure to the same message', () => {
    showCastFailure('movieId:m1', 'Den TV')
    vi.advanceTimersByTime(200)

    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905 })

    expect(shown()).toEqual([
      "Den TV can't play this title",
      "Den TV can't play this title (error 905)",
    ])
    const ids = vi
      .mocked(toast.error)
      .mock.calls.map(([, options]) => options?.id)
    expect(ids[0]).toBeDefined()
    expect(ids[1]).toBe(ids[0])
  })

  it('draws the message once for a code the TV repeats', () => {
    showCastFailure('movieId:m1', 'Den TV')
    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905 })

    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905, detail: 'x' })

    expect(shown()).toHaveLength(2)
  })

  it("prefers the TV's codes to the one this page was given", () => {
    expect(noteLoadRefused('movieId:m1', 'load_media_failed')).toBe(
      'load_media_failed',
    )
    showCastFailure('movieId:m1', 'Den TV')
    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905 })

    expect(shown()).toEqual([
      "Den TV can't play this title (error load_media_failed)",
      "Den TV can't play this title (error 905)",
    ])
  })

  it('lists each code once, oldest first', () => {
    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 301 })
    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 301 })
    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 102 })

    showCastFailure('movieId:m1', 'Den TV')

    expect(shown()).toEqual(["Den TV can't play this title (errors 301, 102)"])
  })

  it('leaves out codes about another title, old codes and errors with no code', () => {
    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 301 })
    vi.advanceTimersByTime(CAST_FAILURE_WINDOW_MS + 1)
    noteTvError({ key: 'movieId:m2', phase: 'loading', code: 905 })
    noteTvError({ key: 'movieId:m1', phase: 'playing', detail: 'no code' })

    showCastFailure('movieId:m1', 'Den TV')

    expect(shown()).toEqual(["Den TV can't play this title"])
  })

  it('leaves a message alone for an error the player recovers from', () => {
    showCastFailure('movieId:m1', 'Den TV')

    // Another page loaded the title again, and its player got past an error.
    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 301, severity: 1 })

    expect(shown()).toEqual(["Den TV can't play this title"])
  })

  it('keeps a recovered error heard after the failure out of a later redraw', () => {
    showCastFailure('movieId:m1', 'Den TV')
    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 301, severity: 1 })

    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905, severity: 2 })

    expect(shown()).toEqual([
      "Den TV can't play this title",
      "Den TV can't play this title (error 905)",
    ])
  })

  it('keeps a code from the far edge of the window when a late one joins it', () => {
    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 301 })
    vi.advanceTimersByTime(CAST_FAILURE_WINDOW_MS - 500)
    showCastFailure('movieId:m1', 'Den TV')
    vi.advanceTimersByTime(1000)

    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 905 })

    expect(shown()).toEqual([
      "Den TV can't play this title (error 301)",
      "Den TV can't play this title (errors 301, 905)",
    ])
  })

  it('never lists the code for a load that made way for another', () => {
    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 904 })
    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905 })

    showCastFailure('movieId:m1', 'Den TV')
    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 904 })

    expect(shown()).toEqual(["Den TV can't play this title (error 905)"])
  })

  it('leaves a message alone once a code comes too long after it', () => {
    showCastFailure('movieId:m1', 'Den TV')
    vi.advanceTimersByTime(CAST_FAILURE_LATE_MS + 1)

    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905 })

    expect(shown()).toEqual(["Den TV can't play this title"])
  })

  it('forgets the codes of a title that is about to load again', () => {
    noteTvError({ key: 'movieId:m1', phase: 'loading', code: 905 })
    forgetCastFailure('movieId:m1')

    showCastFailure('movieId:m1', 'Den TV')

    expect(shown()).toEqual(["Den TV can't play this title"])
  })

  it('does not bring the message back for an error from a new load of the title', () => {
    showCastFailure('movieId:m1', 'Den TV')
    forgetCastFailure('movieId:m1')

    // The new load plays, and its player recovers from an error on the way.
    noteTvError({ key: 'movieId:m1', phase: 'playing', code: 301 })

    expect(shown()).toEqual(["Den TV can't play this title"])
  })
})

describe('noteLoadRefused', () => {
  it("reads the code from Google's error object", () => {
    expect(
      noteLoadRefused('movieId:m1', {
        code: 'session_error',
        description: 'LOAD_FAILED',
      }),
    ).toBe('session_error')
  })

  it('calls anything else unknown', () => {
    expect(noteLoadRefused('movieId:m1', undefined)).toBe('unknown')
    expect(noteLoadRefused('movieId:m1', new Error('boom'))).toBe('unknown')
  })
})
