import { create } from '@bufbuild/protobuf'
import { PlaybackCapabilitiesSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { Config } from '#/config.js'
import { ART_URL_WINDOW_MS } from '#/routers/cinema/constants.js'
import {
  createArtUrlSigner,
  supportsVideoCodec,
} from '#/routers/cinema/convert.js'
import { describe, expect, it } from 'vitest'

const ctx = {
  config: {
    gatewayUrl: 'https://gateway.example.test',
    ticketSecret: 'test-ticket-secret-that-is-32-bytes-or-more',
  } as Config,
}

const WINDOW_START = Date.UTC(2026, 0, 1, 10)

function signAt(time: number, objectId: string | null = 'object-1') {
  return createArtUrlSigner(ctx, () => time)(objectId)
}

describe('createArtUrlSigner', () => {
  it('keeps the same URL for an image within one window', () => {
    const first = signAt(WINDOW_START)
    expect(first).toContain('object-1')
    expect(signAt(WINDOW_START + ART_URL_WINDOW_MS - 1)).toBe(first)
  })

  it('signs a new URL once the window rolls over', () => {
    expect(signAt(WINDOW_START + ART_URL_WINDOW_MS)).not.toBe(
      signAt(WINDOW_START),
    )
  })

  it('returns empty when there is no stored art', () => {
    expect(signAt(WINDOW_START, null)).toBe('')
  })
})

describe('supportsVideoCodec', () => {
  const caps = (...videoCodecs: string[]) =>
    create(PlaybackCapabilitiesSchema, { videoCodecs })

  it('matches each sample entry to its capability name', () => {
    expect(supportsVideoCodec(caps('h264'), 'avc1.64001F')).toBe(true)
    expect(supportsVideoCodec(caps('h264'), 'avc3.640028')).toBe(true)
    expect(supportsVideoCodec(caps('hevc'), 'hvc1.2.4.L150.B0')).toBe(true)
    expect(supportsVideoCodec(caps('hevc'), 'dvh1.05.06')).toBe(true)
    expect(supportsVideoCodec(caps('AV1'), 'av01.0.08M.08')).toBe(true)
    expect(supportsVideoCodec(caps('h264', 'hevc'), 'av01.0.08M.08')).toBe(
      false,
    )
  })

  it('refuses an unknown or unread codec and missing capabilities', () => {
    expect(supportsVideoCodec(caps('h264'), null)).toBe(false)
    expect(supportsVideoCodec(caps('h264'), 'vp09.00.40.08')).toBe(false)
    expect(supportsVideoCodec(undefined, 'avc1.64001F')).toBe(false)
  })
})
