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

  it('splits saved titles by kind', () => {
    expect(
      myListIdsToWire([
        { kind: 'movie', id: 'm1' },
        { kind: 'series', id: 's1' },
        { kind: 'movie', id: 'm2' },
      ]),
    ).toEqual({ movieIds: ['m1', 'm2'], seriesIds: ['s1'] })
  })
})
