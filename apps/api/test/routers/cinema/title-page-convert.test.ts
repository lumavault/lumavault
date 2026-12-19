import {
  CrewRole,
  TitleState,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import type { CatalogEpisode } from '#/data/cinema/episode/types.js'
import {
  castMemberToWire,
  crewMemberToWire,
  personToWire,
  seriesStateOf,
  titleStateOf,
  trailerToWire,
} from '#/routers/cinema/title-page-convert.js'
import { describe, expect, it } from 'vitest'

const artUrl = (objectId: string | null) =>
  objectId ? `signed:${objectId}` : ''

const person = { id: 'p1', name: 'Keanu Reeves', photoObjectId: 'obj-1' }

describe('title page converters', () => {
  it('signs a stored photo and leaves a missing one empty', () => {
    expect(personToWire(person, artUrl)).toEqual({
      id: 'p1',
      name: 'Keanu Reeves',
      photoUrl: 'signed:obj-1',
    })
    expect(
      personToWire({ ...person, photoObjectId: null }, artUrl).photoUrl,
    ).toBe('')
  })

  it('converts cast with an empty character when TMDB has none', () => {
    expect(castMemberToWire({ person, character: 'Neo' }, artUrl)).toEqual({
      person: personToWire(person, artUrl),
      character: 'Neo',
    })
    expect(
      castMemberToWire({ person, character: null }, artUrl).character,
    ).toBe('')
  })

  it('maps crew roles', () => {
    expect(crewMemberToWire({ person, role: 'director' }, artUrl).role).toBe(
      CrewRole.DIRECTOR,
    )
    expect(crewMemberToWire({ person, role: 'creator' }, artUrl).role).toBe(
      CrewRole.CREATOR,
    )
  })

  it('converts a trailer', () => {
    expect(trailerToWire({ youtubeKey: 'abc', name: 'Trailer' })).toEqual({
      youtubeKey: 'abc',
      name: 'Trailer',
    })
  })
})

describe('title states', () => {
  const job = (status: DownloadJobRow['status']) =>
    ({ status }) as DownloadJobRow

  it('puts Playable over Requested over Evicted', () => {
    expect(titleStateOf(true, job('queued'))).toBe(TitleState.PLAYABLE)
    expect(titleStateOf(false, job('queued'))).toBe(TitleState.REQUESTED)
    expect(titleStateOf(false, job('downloading'))).toBe(TitleState.REQUESTED)
    expect(titleStateOf(false, undefined)).toBe(TitleState.EVICTED)
  })

  it('treats a finished, failed or cancelled job as not requested', () => {
    for (const status of ['ready', 'unavailable', 'cancelled'] as const) {
      expect(titleStateOf(false, job(status))).toBe(TitleState.EVICTED)
    }
  })

  it('makes a series playable when any episode is, else its first episode decides', () => {
    const ep = (id: string, playable: boolean) =>
      ({ id, addedAt: playable ? new Date() : null }) as CatalogEpisode
    const states = new Map([
      ['a', TitleState.EVICTED],
      ['b', TitleState.REQUESTED],
    ])
    expect(seriesStateOf([ep('a', false), ep('b', true)], states)).toBe(
      TitleState.PLAYABLE,
    )
    expect(seriesStateOf([ep('b', false), ep('a', false)], states)).toBe(
      TitleState.REQUESTED,
    )
    expect(seriesStateOf([ep('a', false), ep('b', false)], states)).toBe(
      TitleState.EVICTED,
    )
  })
})
