import { create } from '@bufbuild/protobuf'
import { MediaFileSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { initialSearch } from '#/components/admin/cinema/match-target'
import { describe, expect, it } from 'vitest'

function unmatched(filename: string) {
  return create(MediaFileSchema, { id: 'f', filename })
}

describe('initialSearch', () => {
  it.each([
    ['the-bear-2x03.mp4', 'the bear'],
    ['Dune.Part.Two.2024.2160p.mp4', 'Dune Part Two'],
    ['Severance.S02E01.mov', 'Severance'],
    ['Arrival (2016).mp4', 'Arrival'],
    ['1917.mp4', '1917'],
    ['home_movie.mp4', 'home movie'],
  ])('turns %s into %s', (filename, expected) => {
    expect(initialSearch(unmatched(filename))).toBe(expected)
  })

  it('starts from the current match title', () => {
    const file = create(MediaFileSchema, {
      filename: 'x.mp4',
      match: {
        case: 'episode',
        value: { seriesTitle: 'The Bear', seasonNumber: 1, episodeNumber: 2 },
      },
    })
    expect(initialSearch(file)).toBe('The Bear')
  })
})
