import type { PlayerManager } from '#/receiver/cast'
import {
  isForcedTextTrack,
  parseStartingTracks,
  type StartingTracks,
} from '#/receiver/messages'
import { applyStartingTracks } from '#/receiver/tracks'
import { fakeCast, type FakeTv } from '#test/support/fake-cast-receiver'
import { describe, expect, it } from 'vitest'

const ENGLISH = { trackId: 1, name: 'English (5.1)', language: 'en' }
const SPANISH = { trackId: 2, name: 'Spanish (5.1)', language: 'es' }
const COMMENTARY = {
  trackId: 3,
  name: 'English (Commentary, Stereo)',
  language: 'en',
}

const SUBS_FORCED = {
  trackId: 10,
  name: 'English (Forced)',
  language: 'en',
  roles: ['forced_subtitle'],
}
const SUBS_ENGLISH = { trackId: 11, name: 'English', language: 'en' }
const SUBS_ENGLISH_CC = { trackId: 12, name: 'English (CC)', language: 'en' }
const SUBS_BRAZILIAN = {
  trackId: 13,
  name: 'Portuguese (Brazil)',
  language: 'pt-BR',
}

// Applies starting tracks on a TV and returns what it turned on. Audio is undefined when the
// TV's own choice was left alone.
function start(tv: FakeTv, tracks: StartingTracks) {
  const cast = fakeCast(tv)
  applyStartingTracks(cast.playerManager as unknown as PlayerManager, tracks)
  return {
    audio: cast.audioTracks.setActiveById.mock.calls[0]?.[0],
    text: cast.textTracks.setActiveByIds.mock.calls[0]?.[0],
  }
}

describe('applyStartingTracks', () => {
  const audioTracks = [ENGLISH, SPANISH, COMMENTARY]
  const textTracks = [
    SUBS_FORCED,
    SUBS_ENGLISH,
    SUBS_ENGLISH_CC,
    SUBS_BRAZILIAN,
  ]

  it('plays the first audio track in the language asked for', () => {
    expect(
      start({ audioTracks }, { audio: { language: 'es' }, text: null }).audio,
    ).toBe(2)
    expect(
      start({ audioTracks }, { audio: { language: 'en' }, text: null }).audio,
    ).toBe(1)
  })

  it('plays the very audio track a title had on before', () => {
    const tracks = {
      audio: { language: 'en', name: 'English (Commentary, Stereo)' },
      text: null,
    }

    expect(start({ audioTracks }, tracks).audio).toBe(3)
  })

  it("keeps the TV's own audio when it lists no track in the language", () => {
    // The TV left the Spanish track out, as it does for another channel count.
    const tv = { audioTracks: [ENGLISH] }

    expect(
      start(tv, { audio: { language: 'es' }, text: null }).audio,
    ).toBeUndefined()
    expect(
      start(tv, {
        audio: { language: 'es', name: 'Spanish (5.1)' },
        text: null,
      }).audio,
    ).toBeUndefined()
  })

  it("keeps the TV's own audio when none is asked for", () => {
    expect(
      start({ audioTracks }, { audio: null, text: null }).audio,
    ).toBeUndefined()
  })

  it('shows a full subtitle track in the language, not the forced one', () => {
    expect(
      start({ textTracks }, { audio: null, text: { language: 'en' } }).text,
    ).toEqual([11])
  })

  it('takes a forced track for a full one by its name when the TV gives it no role', () => {
    const tv = {
      textTracks: [{ ...SUBS_FORCED, roles: undefined }, SUBS_ENGLISH],
    }

    expect(start(tv, { audio: null, text: { language: 'en' } }).text).toEqual([
      11,
    ])
  })

  it('matches a language whatever its region', () => {
    expect(
      start({ textTracks }, { audio: null, text: { language: 'pt' } }).text,
    ).toEqual([13])
    expect(
      start({ textTracks }, { audio: null, text: { language: 'en-US' } }).text,
    ).toEqual([11])
  })

  it('shows the very subtitle track a title had on before, forced or not', () => {
    expect(
      start(
        { textTracks },
        { audio: null, text: { language: 'en', name: 'English (CC)' } },
      ).text,
    ).toEqual([12])
    expect(
      start(
        { textTracks },
        { audio: null, text: { language: 'en', name: 'English (Forced)' } },
      ).text,
    ).toEqual([10])
  })

  it('shows the first full track when none is in the language', () => {
    expect(
      start({ textTracks }, { audio: null, text: { language: 'ja' } }).text,
    ).toEqual([11])
    expect(
      start({ textTracks }, { audio: null, text: { language: '' } }).text,
    ).toEqual([11])
  })

  it('turns subtitles off when none are asked for, or only forced ones exist', () => {
    expect(start({ textTracks }, { audio: null, text: null }).text).toEqual([])
    expect(
      start(
        { textTracks: [SUBS_FORCED] },
        { audio: null, text: { language: 'en' } },
      ).text,
    ).toEqual([])
  })

  it('still sets subtitles when the audio choice throws', () => {
    const cast = fakeCast({ textTracks })
    cast.playerManager.getAudioTracksManager = () => {
      throw new Error('tracks are not available')
    }

    applyStartingTracks(cast.playerManager as unknown as PlayerManager, {
      audio: { language: 'en' },
      text: { language: 'en' },
    })

    expect(cast.textTracks.setActiveByIds).toHaveBeenCalledExactlyOnceWith([11])
  })
})

describe('parseStartingTracks', () => {
  it('reads a choice of audio and subtitles', () => {
    expect(
      parseStartingTracks({
        audio: { language: 'es', name: 'Spanish (5.1)', extra: 1 },
        text: null,
      }),
    ).toEqual({ audio: { language: 'es', name: 'Spanish (5.1)' }, text: null })
    expect(
      parseStartingTracks({ audio: null, text: { language: '' } }),
    ).toEqual({ audio: null, text: { language: '' } })
  })

  it.each([
    ['nothing', undefined],
    ['text', 'es'],
    ['a missing kind', { audio: null }],
    ['a track with no language', { audio: { name: 'Spanish' }, text: null }],
    ['a track that is not an object', { audio: 'es', text: null }],
  ])('refuses %s', (_name, data) => {
    expect(parseStartingTracks(data)).toBeNull()
  })
})

describe('isForcedTextTrack', () => {
  it('goes by the role or by the name the playlist gives', () => {
    expect(isForcedTextTrack({ roles: ['forced_subtitle'] })).toBe(true)
    expect(isForcedTextTrack({ name: 'English (Forced)' })).toBe(true)
    expect(isForcedTextTrack({ name: 'English (CC, Forced)' })).toBe(true)
    expect(isForcedTextTrack({ name: 'English', roles: ['subtitle'] })).toBe(
      false,
    )
    expect(isForcedTextTrack({})).toBe(false)
  })
})
