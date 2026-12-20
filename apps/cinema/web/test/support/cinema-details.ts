import { create } from '@bufbuild/protobuf'
import {
  CastMemberSchema,
  CrewMemberSchema,
  CrewRole,
  GenreSchema,
  PersonSchema,
  TrailerSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { TitleCredits } from '#/components/title/cast-and-crew'

export function makePerson(id: string, name: string, photoUrl = '') {
  return create(PersonSchema, { id, name, photoUrl })
}

export function makeCast(
  id: string,
  name: string,
  character = '',
  photoUrl = '',
) {
  return create(CastMemberSchema, {
    person: makePerson(id, name, photoUrl),
    character,
  })
}

export function makeCrew(id: string, name: string, role: CrewRole) {
  return create(CrewMemberSchema, { person: makePerson(id, name), role })
}

export const NO_DETAILS: TitleCredits = {
  genres: [],
  cast: [],
  crew: [],
  trailers: [],
  similarTitles: [],
}

export function makeDetails(
  init: Partial<TitleCredits> = {},
  role = CrewRole.DIRECTOR,
): TitleCredits {
  return {
    genres: [
      create(GenreSchema, { id: 'g1', name: 'Drama' }),
      create(GenreSchema, { id: 'g2', name: 'Science Fiction' }),
    ],
    cast: [
      makeCast('p1', 'Amy Adams', 'Louise Banks', 'https://art.test/p1'),
      makeCast('p2', 'Jeremy Renner', 'Ian Donnelly'),
    ],
    crew: [makeCrew('p3', 'Denis Villeneuve', role)],
    trailers: [
      create(TrailerSchema, { youtubeKey: 'abc123', name: 'Official Trailer' }),
    ],
    similarTitles: [],
    ...init,
  }
}
