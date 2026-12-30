import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { seasonsToRead } from '#/workers/cinema-sources-upcoming/plan.js'
import { describe, expect, it } from 'vitest'

const NOW = new Date('2027-03-01T12:00:00Z')

function season(seasonNumber: number, airDate: string | null) {
  return {
    seasonNumber,
    name: `Season ${seasonNumber}`,
    episodeCount: 8,
    airDate,
  }
}

const series = {
  seasons: [
    season(0, '2020-01-01'),
    season(1, '2021-01-01'),
    season(2, '2023-01-01'),
    season(3, '2025-01-01'),
    season(4, null),
  ],
}

describe('seasonsToRead', () => {
  it('reads from the latest started season through the last', () => {
    expect(seasonsToRead(series, [], [], NOW)).toEqual([3, 4])
  })

  it('reaches back to a waiting job, but never for a special', () => {
    const job = (seasonNumber: number) =>
      ({ seasonNumber }) as unknown as DownloadJobRow
    expect(seasonsToRead(series, [], [job(2)], NOW)).toEqual([2, 3, 4])
    expect(seasonsToRead(series, [], [job(0)], NOW)).toEqual([3, 4])
  })
})
