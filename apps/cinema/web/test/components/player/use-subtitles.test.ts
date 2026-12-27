import { act, renderHook } from '@testing-library/react'
import { SUBTITLE_PREF_STORAGE_KEY } from '#/components/player/constants'
import { useSubtitles } from '#/components/player/use-subtitles'
import { makeSubtitleTrack } from '#test/support/render-player'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const english = makeSubtitleTrack({ id: 'en', language: 'en' })
const englishSdh = makeSubtitleTrack({
  id: 'en-sdh',
  language: 'en',
  label: 'English (SDH)',
})
const spanish = makeSubtitleTrack({ id: 'es', language: 'es' })

function remember(enabled: boolean, language: string | null) {
  window.localStorage.setItem(
    SUBTITLE_PREF_STORAGE_KEY,
    JSON.stringify({ enabled, language, foreignAudioEnabled: true }),
  )
}

function remembered() {
  return JSON.parse(window.localStorage.getItem(SUBTITLE_PREF_STORAGE_KEY)!)
}

// A player with subtitles off and a title's tracks loaded.
function renderLoaded() {
  const rendered = renderHook(() => useSubtitles({ foreignAudio: false }))
  act(() => {
    rendered.result.current.replaceTracks([english, englishSdh, spanish])
  })
  return rendered
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  window.localStorage.clear()
})

describe('a subtitle choice changed outside the player', () => {
  it('shows subtitles by the choice once it is read again', () => {
    const { result } = renderLoaded()
    expect(result.current.activeTrackId).toBeNull()
    remember(true, 'es')

    act(() => result.current.reloadPreference())

    expect(result.current.activeTrackId).toBe('es')
  })

  it('builds the next choice on it, not on what the player read at first', () => {
    const { result } = renderLoaded()
    remember(true, 'es')
    act(() => result.current.reloadPreference())

    act(() => result.current.toggle())

    expect(result.current.activeTrackId).toBeNull()
    expect(remembered()).toMatchObject({ enabled: false, language: 'es' })
  })

  it('keeps the very track the viewer picked when nothing changed', () => {
    const { result } = renderLoaded()
    act(() => result.current.selectTrack('en-sdh'))

    act(() => result.current.reloadPreference())

    expect(result.current.activeTrackId).toBe('en-sdh')
  })
})
