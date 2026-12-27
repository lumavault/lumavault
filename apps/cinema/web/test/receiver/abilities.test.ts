import { detectAbilities } from '#/receiver/abilities'
import type { CastReceiverContext } from '#/receiver/cast'
import { fakeCast, type FakeTv } from '#test/support/fake-cast-receiver'
import { describe, expect, it } from 'vitest'

function contextOf(tv: FakeTv) {
  return fakeCast(tv).context
}

function abilitiesOf(tv: FakeTv) {
  return detectAbilities(contextOf(tv) as unknown as CastReceiverContext)
}

describe('detectAbilities', () => {
  it('reports an H.264 only TV at 1080p in standard range', () => {
    expect(
      abilitiesOf({ maxHeightByCodec: { avc1: 1080 }, deviceCapabilities: {} }),
    ).toEqual({
      videoCodecs: ['h264'],
      hdr: false,
      dolbyVision: false,
      maxWidth: 1920,
      maxHeight: 1080,
    })
  })

  it('reports HEVC, AV1, HDR and Dolby Vision on a TV that plays them', () => {
    expect(
      abilitiesOf({
        maxHeightByCodec: { avc1: 2160, hvc1: 2160, av01: 2160 },
        decodesDolbyVision: true,
        deviceCapabilities: { is_hdr_supported: true, is_dv_supported: true },
      }),
    ).toEqual({
      videoCodecs: ['h264', 'hevc', 'av1'],
      hdr: true,
      dolbyVision: true,
      maxWidth: 3840,
      maxHeight: 2160,
    })
  })

  it('lists HEVC on a TV that plays it only up to 1080p', () => {
    expect(
      abilitiesOf({
        maxHeightByCodec: { avc1: 1080, hvc1: 1080 },
        deviceCapabilities: { is_hdr_supported: true },
      }),
    ).toMatchObject({
      videoCodecs: ['h264', 'hevc'],
      hdr: true,
      maxWidth: 1920,
      maxHeight: 1080,
    })
  })

  it('asks about each size with a codec string of that size', () => {
    const context = contextOf({ maxHeightByCodec: { avc1: 2160, hvc1: 1080 } })

    detectAbilities(context as unknown as CastReceiverContext)

    expect(context.canDisplayType).toHaveBeenCalledWith(
      'video/mp4',
      'avc1.640033',
      3840,
      2160,
    )
    expect(context.canDisplayType).toHaveBeenCalledWith(
      'video/mp4',
      'hvc1.2.4.L120.B0',
      1920,
      1080,
    )
  })

  it('uses the largest picture any decoded codec plays', () => {
    expect(
      abilitiesOf({
        maxHeightByCodec: { avc1: 1080, hvc1: 2160 },
        deviceCapabilities: {},
      }),
    ).toMatchObject({
      videoCodecs: ['h264', 'hevc'],
      maxWidth: 3840,
      maxHeight: 2160,
    })
  })

  it('reports Dolby Vision only when the TV both shows and decodes it', () => {
    const avc1 = { avc1: 1080 }
    expect(
      abilitiesOf({
        maxHeightByCodec: avc1,
        decodesDolbyVision: false,
        deviceCapabilities: { is_hdr_supported: true, is_dv_supported: true },
      }),
    ).toMatchObject({ hdr: true, dolbyVision: false })
    expect(
      abilitiesOf({
        maxHeightByCodec: avc1,
        decodesDolbyVision: true,
        deviceCapabilities: { is_hdr_supported: true, is_dv_supported: false },
      }),
    ).toMatchObject({ hdr: true, dolbyVision: false })
  })

  it('reports nothing for a TV that plays none of the sizes', () => {
    expect(abilitiesOf({ deviceCapabilities: {} })).toEqual({
      videoCodecs: [],
      hdr: false,
      dolbyVision: false,
      maxWidth: 0,
      maxHeight: 0,
    })
  })

  it('reports no HDR while the Cast system is not ready', () => {
    expect(
      abilitiesOf({
        maxHeightByCodec: { avc1: 720 },
        decodesDolbyVision: true,
        deviceCapabilities: null,
      }),
    ).toEqual({
      videoCodecs: ['h264'],
      hdr: false,
      dolbyVision: false,
      maxWidth: 1280,
      maxHeight: 720,
    })
  })
})
