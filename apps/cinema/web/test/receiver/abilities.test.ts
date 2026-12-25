import { detectAbilities } from '#/receiver/abilities'
import type { CastReceiverContext } from '#/receiver/cast'
import { describe, expect, it } from 'vitest'

import { fakeCast, type FakeTv } from './fake-cast'

const H264 = 'avc1.640028'
const HEVC = 'hvc1.2.4.L153.B0'
const AV1 = 'av01.0.13M.10'

function abilitiesOf(tv: FakeTv) {
  return detectAbilities(fakeCast(tv).context as unknown as CastReceiverContext)
}

describe('detectAbilities', () => {
  it('reports an H.264 only TV at 1080p in standard range', () => {
    expect(
      abilitiesOf({
        maxHeightByCodec: { [H264]: 1080 },
        deviceCapabilities: {},
      }),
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
        maxHeightByCodec: { [H264]: 2160, [HEVC]: 2160, [AV1]: 2160 },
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

  it('uses the largest picture any decoded codec plays', () => {
    const abilities = abilitiesOf({
      maxHeightByCodec: { [H264]: 1080, [HEVC]: 2160 },
      deviceCapabilities: { is_hdr_supported: true },
    })
    expect(abilities.videoCodecs).toEqual(['h264', 'hevc'])
    expect(abilities).toMatchObject({ maxWidth: 3840, maxHeight: 2160 })
  })

  it('reports HDR without Dolby Vision', () => {
    expect(
      abilitiesOf({
        maxHeightByCodec: { [H264]: 1080 },
        deviceCapabilities: { is_hdr_supported: true, is_dv_supported: false },
      }),
    ).toMatchObject({ hdr: true, dolbyVision: false })
  })

  it('reports no size when the TV names none', () => {
    // Decodes H.264 but answers no to every size.
    expect(
      abilitiesOf({ maxHeightByCodec: { [H264]: 0 }, deviceCapabilities: {} }),
    ).toMatchObject({ videoCodecs: ['h264'], maxWidth: 0, maxHeight: 0 })
  })

  it('reports no HDR while the Cast system is not ready', () => {
    expect(
      abilitiesOf({
        maxHeightByCodec: { [H264]: 720 },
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
