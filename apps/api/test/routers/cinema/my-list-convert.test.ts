import { randomUUID } from 'node:crypto'
import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { TitleRefSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  myListIdsToWire,
  titleRefFromWire,
} from '#/routers/cinema/my-list-convert.js'
import { describe, expect, it } from 'vitest'

describe('My List converters', () => {
  it('reads a movie or series reference', () => {
    const id = randomUUID()
    expect(
      titleRefFromWire(
        create(TitleRefSchema, { target: { case: 'movieId', value: id } }),
      ),
    ).toEqual({ kind: 'movie', id })
    expect(
      titleRefFromWire(
        create(TitleRefSchema, { target: { case: 'seriesId', value: id } }),
      ),
    ).toEqual({ kind: 'series', id })
  })

  it('rejects a missing or malformed reference', () => {
    for (const ref of [
      undefined,
      create(TitleRefSchema, {}),
      create(TitleRefSchema, { target: { case: 'movieId', value: 'nope' } }),
    ]) {
      expect(() => titleRefFromWire(ref)).toThrow(
        expect.objectContaining({ code: Code.InvalidArgument }) as ConnectError,
      )
    }
  })

  it('splits saved library titles by kind and skips ones outside the library', () => {
    expect(
      myListIdsToWire([
        { kind: 'movie', tmdbId: 1, libraryId: 'm1' },
        { kind: 'series', tmdbId: 1, libraryId: 's1' },
        { kind: 'movie', tmdbId: 2, libraryId: null },
        { kind: 'movie', tmdbId: 3, libraryId: 'm2' },
      ]),
    ).toEqual({ movieIds: ['m1', 'm2'], seriesIds: ['s1'] })
  })
})
