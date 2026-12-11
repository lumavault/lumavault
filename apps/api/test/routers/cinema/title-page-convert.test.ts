import { CrewRole } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  castMemberToWire,
  crewMemberToWire,
  personToWire,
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
