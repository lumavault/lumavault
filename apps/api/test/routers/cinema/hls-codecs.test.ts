import { describeSampleEntry } from '#/routers/cinema/hls-codecs.js'
import {
  audioEntry,
  avcC,
  box,
  bytes,
  colr,
  dec3,
  esds,
  visualEntry,
} from '#test/support/fmp4.js'
import { describe, expect, it } from 'vitest'

// hvcC for HEVC Main 10, level 5.1, with x265's 0x90 constraint byte.
const MAIN10_HVCC = box(
  'hvcC',
  bytes(1, 0x02, 0x20, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 153),
)

describe('describeSampleEntry', () => {
  it('names H.264 by profile, compatibility and level, with its picture size', () => {
    expect(
      describeSampleEntry(
        'avc1',
        visualEntry('avc1', 1920, 1080, avcC(0x64, 0x00, 0x28)),
      ),
    ).toEqual({
      codec: 'avc1.640028',
      width: 1920,
      height: 1080,
      videoRange: 'sdr',
      atmos: false,
    })
  })

  it('names HEVC Main 10 and reads PQ and HLG from colr', () => {
    expect(
      describeSampleEntry(
        'hvc1',
        visualEntry('hvc1', 3840, 2160, MAIN10_HVCC, colr(16)),
      ),
    ).toEqual({
      codec: 'hvc1.2.4.L153.90',
      width: 3840,
      height: 2160,
      videoRange: 'pq',
      atmos: false,
    })
    expect(
      describeSampleEntry(
        'hvc1',
        visualEntry('hvc1', 3840, 2160, MAIN10_HVCC, colr(18)),
      ).videoRange,
    ).toBe('hlg')
  })

  it('labels Dolby Vision 8 by its HEVC base only', () => {
    const dvvC = box('dvvC', bytes(1, 0, (8 << 1) | 0, (6 << 3) | 0x05, 0x10))
    expect(
      describeSampleEntry(
        'hvc1',
        visualEntry('hvc1', 3840, 2160, MAIN10_HVCC, dvvC, colr(16)),
      ),
    ).toEqual({
      codec: 'hvc1.2.4.L153.90',
      width: 3840,
      height: 2160,
      videoRange: 'pq',
      atmos: false,
    })
  })

  it('names a Dolby Vision 5 sample entry by its profile and level as PQ', () => {
    const dvcC = box('dvcC', bytes(1, 0, (5 << 1) | 0, (6 << 3) | 0x04, 0))
    expect(
      describeSampleEntry('dvh1', visualEntry('dvh1', 3840, 2160, dvcC)),
    ).toEqual({
      codec: 'dvh1.05.06',
      width: 3840,
      height: 2160,
      videoRange: 'pq',
      atmos: false,
    })
  })

  it('names AV1 by profile, level, tier and bit depth', () => {
    const av1C = box('av1C', bytes(0x81, (0 << 5) | 8, 0x40, 0))
    expect(
      describeSampleEntry('av01', visualEntry('av01', 1920, 1080, av1C)).codec,
    ).toBe('av01.0.08M.10')
  })

  it('names AAC, HE-AAC, E-AC-3 and AC-3 audio', () => {
    expect(describeSampleEntry('mp4a', audioEntry('mp4a', esds(2)))).toEqual({
      codec: 'mp4a.40.2',
      width: null,
      height: null,
      videoRange: null,
      atmos: false,
    })
    expect(describeSampleEntry('mp4a', audioEntry('mp4a', esds(5))).codec).toBe(
      'mp4a.40.5',
    )
    expect(describeSampleEntry('ec-3', audioEntry('ec-3')).codec).toBe('ec-3')
    expect(describeSampleEntry('ac-3', audioEntry('ac-3')).codec).toBe('ac-3')
  })

  it('reads the Atmos marker from an E-AC-3 dec3 box', () => {
    const atmos = (...children: Uint8Array[]) =>
      describeSampleEntry('ec-3', audioEntry('ec-3', ...children)).atmos
    expect(atmos(dec3(true))).toBe(true)
    expect(atmos(dec3(false))).toBe(false)
    expect(atmos()).toBe(false)
    // 7.1 with a dependent substream carries a 9-bit channel location before the marker.
    expect(
      atmos(box('dec3', bytes(0x00, 0x00, 0x20, 0x0f, 0x02, 0x02, 0x01, 0x10))),
    ).toBe(true)
    expect(atmos(box('dec3', bytes(0x00, 0x00, 0x20, 0x0f, 0x02, 0x02)))).toBe(
      false,
    )
  })

  it('leaves the codec unknown for a sample entry without its config box', () => {
    expect(
      describeSampleEntry('avc1', visualEntry('avc1', 640, 360)).codec,
    ).toBeNull()
    expect(
      describeSampleEntry('mp4v', visualEntry('mp4v', 640, 360)).codec,
    ).toBeNull()
  })
})
