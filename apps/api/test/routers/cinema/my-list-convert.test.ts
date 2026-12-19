import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  TmdbTitleRefSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  myListIdsToWire,
  myListTitleFromWire,
} from '#/routers/cinema/my-list-convert.js'
import { describe, expect, it } from 'vitest'

describe('My List converters', () => {
  it('reads a movie or series key', () => {
    expect(
      myListTitleFromWire(
        create(TmdbTitleRefSchema, { kind: CatalogKind.MOVIE, tmdbId: 7 }),
      ),
    ).toEqual({ kind: 'movie', tmdbId: 7 })
    expect(
      myListTitleFromWire(
        create(TmdbTitleRefSchema, { kind: CatalogKind.SERIES, tmdbId: 7 }),
      ),
    ).toEqual({ kind: 'series', tmdbId: 7 })
  })

  it('rejects a missing key, an unknown kind or a non-positive ID', () => {
    for (const ref of [
      undefined,
      create(TmdbTitleRefSchema, { tmdbId: 7 }),
      create(TmdbTitleRefSchema, { kind: 3 as CatalogKind, tmdbId: 7 }),
      create(TmdbTitleRefSchema, { kind: CatalogKind.MOVIE }),
      create(TmdbTitleRefSchema, { kind: CatalogKind.MOVIE, tmdbId: -1 }),
    ]) {
      expect(() => myListTitleFromWire(ref)).toThrow(
        expect.objectContaining({ code: Code.InvalidArgument }) as ConnectError,
      )
    }
  })

  it('splits every saved title by kind, in the library or not', () => {
    expect(
      myListIdsToWire([
        { kind: 'movie', tmdbId: 1 },
        { kind: 'series', tmdbId: 1 },
        { kind: 'movie', tmdbId: 2 },
      ]),
    ).toEqual({ movieTmdbIds: [1, 2], seriesTmdbIds: [1] })
  })
})
