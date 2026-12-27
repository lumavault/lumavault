import {
  parseAbilities,
  parseDebugAnswer,
  parseProgress,
  parseReceiverError,
} from '#/components/player/cast-answers'
import type { ReceiverAbilities } from '#/receiver/messages'
import { describe, expect, it } from 'vitest'

const ABILITIES: ReceiverAbilities = {
  videoCodecs: ['h264', 'hevc'],
  hdr: true,
  dolbyVision: false,
  maxWidth: 3840,
  maxHeight: 2160,
}

describe('parseProgress', () => {
  it("reads the receiver's word on a title", () => {
    expect(
      parseProgress('{"type":"progress","key":"movieId:m1","saving":true}'),
    ).toEqual({ key: 'movieId:m1', saving: true })
  })

  it.each([
    ['another message', '{"type":"abilities","abilities":{}}'],
    ['no title', '{"type":"progress","saving":true}'],
    [
      'a saving that is not yes or no',
      '{"type":"progress","key":"k","saving":1}',
    ],
    ['text that is not JSON', 'progress'],
    ['a list', '[]'],
  ])('reads nothing from %s', (_name, message) => {
    expect(parseProgress(message)).toBeNull()
  })
})

describe('parseAbilities', () => {
  it('reads a full answer', () => {
    expect(
      parseAbilities(
        JSON.stringify({ type: 'abilities', abilities: ABILITIES }),
      ),
    ).toEqual(ABILITIES)
  })

  it.each([
    ['null', 'null'],
    ['no abilities', JSON.stringify({ type: 'abilities' })],
    [
      'a codec that is not text',
      JSON.stringify({
        type: 'abilities',
        abilities: { ...ABILITIES, videoCodecs: [1] },
      }),
    ],
    [
      'a missing size',
      JSON.stringify({
        type: 'abilities',
        abilities: { ...ABILITIES, maxHeight: undefined },
      }),
    ],
  ])('refuses %s', (_name, message) => {
    expect(parseAbilities(message)).toBeNull()
  })
})

describe('parseReceiverError', () => {
  it('reads an error with all its details', () => {
    const error = {
      key: 'movieId:m1',
      phase: 'loading',
      code: 905,
      reason: 'GENERIC_LOAD_ERROR',
      severity: 2,
      detail: '{"shakaErrorData":{"code":3016}}',
    }

    expect(
      parseReceiverError(JSON.stringify({ type: 'error', error })),
    ).toEqual(error)
  })

  it('reads an error with no code, and drops details of the wrong kind', () => {
    expect(
      parseReceiverError(
        JSON.stringify({
          type: 'error',
          error: { key: '', phase: 'playing', code: '905', severity: 'bad' },
        }),
      ),
    ).toEqual({ key: '', phase: 'playing' })
  })

  it.each([
    ['another message', '{"type":"debug","enabled":true}'],
    ['no error', '{"type":"error"}'],
    ['no title key', '{"type":"error","error":{"phase":"loading"}}'],
    ['an unknown phase', '{"type":"error","error":{"key":"k","phase":"x"}}'],
    ['text that is not JSON', 'error'],
  ])('reads nothing from %s', (_name, message) => {
    expect(parseReceiverError(message)).toBeNull()
  })
})

describe('parseDebugAnswer', () => {
  it('reads an overlay that was switched', () => {
    expect(parseDebugAnswer('{"type":"debug","enabled":true}')).toEqual({
      enabled: true,
    })
  })

  it('reads why an overlay was not switched', () => {
    expect(
      parseDebugAnswer('{"type":"debug","enabled":true,"problem":"not yet"}'),
    ).toEqual({ enabled: true, problem: 'not yet' })
  })

  it.each([
    ['another message', '{"type":"setDebug","enabled":true}'],
    ['a switch that is not yes or no', '{"type":"debug","enabled":"yes"}'],
    ['a list', '[]'],
  ])('reads nothing from %s', (_name, message) => {
    expect(parseDebugAnswer(message)).toBeNull()
  })
})
