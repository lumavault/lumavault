import { create } from '@bufbuild/protobuf'
import { TitleLiveStatsSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  formatPlaceInLine,
  formatTimeLeft,
  statsParts,
} from '#/components/sources/download-stats'
import { describe, expect, it } from 'vitest'

describe('download stats text', () => {
  it('reads the place in line as an ordinal', () => {
    expect(formatPlaceInLine(1)).toBe('1st in line')
    expect(formatPlaceInLine(2)).toBe('2nd in line')
    expect(formatPlaceInLine(3)).toBe('3rd in line')
    expect(formatPlaceInLine(4)).toBe('4th in line')
    expect(formatPlaceInLine(11)).toBe('11th in line')
    expect(formatPlaceInLine(12)).toBe('12th in line')
    expect(formatPlaceInLine(22)).toBe('22nd in line')
  })

  it('rounds time left up to whole minutes', () => {
    expect(formatTimeLeft(20)).toBe('Under 1 min left')
    expect(formatTimeLeft(61)).toBe('2 min left')
    expect(formatTimeLeft(3600)).toBe('1 h left')
    expect(formatTimeLeft(3900)).toBe('1 h 5 min left')
  })

  it('leaves out what is not known', () => {
    expect(statsParts(undefined, undefined)).toEqual([])
    expect(
      statsParts(
        undefined,
        create(TitleLiveStatsSchema, {
          bytesPerSecond: 512n * 1024n,
          connectedSources: 1,
        }),
      ),
    ).toEqual(['512 KB/s', '1 connection'])
  })
})
