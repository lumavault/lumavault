import { readFirstSample, readVideoConfig } from '#/components/player/fmp4'
import {
  av1C,
  avcC,
  box,
  bytes,
  concat,
  h264Fmp4,
  hvcC,
  moov,
  u32,
  u64,
  visualEntry,
} from '#test/support/fmp4'
import { describe, expect, it } from 'vitest'

function initOf(entry: Uint8Array, handler: 'vide' | 'soun' = 'vide') {
  return concat(box('ftyp', new Uint8Array(8)), moov(handler, entry))
}

describe('readVideoConfig', () => {
  it('reads the H.264 codec, avcC and coded size', () => {
    const config = readVideoConfig(
      initOf(visualEntry('avc1', 1920, 1080, avcC())),
    )

    expect(config).toEqual({
      codec: 'avc1.640028',
      description: bytes(1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0x00),
      codedWidth: 1920,
      codedHeight: 1080,
    })
  })

  it('reads the HEVC codec from hvcC', () => {
    const config = readVideoConfig(
      initOf(visualEntry('hvc1', 3840, 2160, hvcC())),
    )

    expect(config?.codec).toBe('hvc1.2.4.L153.90')
    expect(config?.description.byteLength).toBe(23)
  })

  it('decodes Dolby Vision through its HEVC base layer', () => {
    // Profile 8, compatibility id 1.
    const dvcC = box('dvcC', bytes(1, 0, 16, 48, 0x10))
    const config = readVideoConfig(
      initOf(visualEntry('dvh1', 3840, 2160, hvcC(), dvcC)),
    )

    expect(config?.codec).toBe('hvc1.2.4.L153.90')
  })

  it('returns null for Dolby Vision without a compatible base layer', () => {
    // Profile 5, compatibility id 0.
    const dvcC = box('dvcC', bytes(1, 0, 10, 48, 0x00))

    expect(
      readVideoConfig(initOf(visualEntry('dvh1', 3840, 2160, hvcC(), dvcC))),
    ).toBeNull()
    expect(
      readVideoConfig(initOf(visualEntry('dvhe', 3840, 2160, hvcC()))),
    ).toBeNull()
  })

  it('reads the AV1 codec from av1C', () => {
    const config = readVideoConfig(
      initOf(visualEntry('av01', 1920, 1080, av1C())),
    )

    expect(config?.codec).toBe('av01.0.12M.10')
  })

  it('returns null without a video track or a known codec', () => {
    expect(
      readVideoConfig(initOf(visualEntry('avc1', 1920, 1080, avcC()), 'soun')),
    ).toBeNull()
    expect(
      readVideoConfig(
        initOf(visualEntry('vp09', 1920, 1080, box('vpcC', new Uint8Array(8)))),
      ),
    ).toBeNull()
    expect(readVideoConfig(new Uint8Array(4))).toBeNull()
  })
})

describe('readFirstSample', () => {
  it('reads the first sample through the trun data offset', () => {
    const fmp4 = h264Fmp4()
    for (const fragment of fmp4.fragments) {
      const range = fmp4.bytes.subarray(
        fragment.offset,
        fragment.offset + fragment.iframeLength,
      )

      expect(readFirstSample(range, fragment.offset)).toEqual(
        fragment.firstSample,
      )
    }
  })

  it('reads the first sample through an absolute tfhd base data offset', () => {
    const sample = new Uint8Array(32).fill(7)
    const rangeOffset = 5000
    // moof and traf headers, then a tfhd with a base data offset and a default sample size.
    const moofSize = 8 + 8 + 28
    const tfhd = box(
      'tfhd',
      u32(0x000011),
      u32(1),
      u64(rangeOffset + moofSize + 8),
      u32(32),
    )
    const range = concat(box('moof', box('traf', tfhd)), box('mdat', sample))

    expect(readFirstSample(range, rangeOffset)).toEqual(sample)
  })

  it('falls back to the start of mdat when the moof gives no offset', () => {
    const sample = new Uint8Array(16).fill(3)
    const tfhd = box('tfhd', u32(0x000010), u32(1), u32(16))
    const range = concat(box('moof', box('traf', tfhd)), box('mdat', sample))

    expect(readFirstSample(range, 0)).toEqual(sample)
  })

  it('returns null when the range stops before the first sample ends', () => {
    const fmp4 = h264Fmp4()
    const fragment = fmp4.fragments[0]!
    const range = fmp4.bytes.subarray(
      fragment.offset,
      fragment.offset + fragment.iframeLength - 1,
    )

    expect(readFirstSample(range, fragment.offset)).toBeNull()
  })

  it('returns null without a moof followed by an mdat', () => {
    expect(readFirstSample(box('mdat', new Uint8Array(8)), 0)).toBeNull()
  })
})
