import { shelfItemToWire } from '#/routers/cinema/home-convert.js'
import { describe, expect, it } from 'vitest'

const artUrl = (objectId: string | null) =>
  objectId ? `signed:${objectId}` : ''
const imageUrl = (slot: string, path: string | null) =>
  path ? `proxy:${slot}${path}` : ''

describe('shelfItemToWire', () => {
  it('wraps an outside title with proxied art and no library ID', () => {
    const item = shelfItemToWire(
      {
        kind: 'outsideTitle',
        title: {
          tmdbId: 603,
          kind: 'movie',
          title: 'The Matrix',
          overview: 'A hacker learns the truth.',
          releaseYear: 1999,
          posterPath: '/p.jpg',
          backdropPath: null,
        },
      },
      artUrl,
      imageUrl,
    )
    expect(item.item).toMatchObject({
      case: 'outsideTitle',
      value: {
        tmdbId: 603,
        title: 'The Matrix',
        inLibrary: false,
        libraryId: '',
        posterUrl: 'proxy:poster/p.jpg',
        backdropUrl: '',
      },
    })
  })

  it('marks a series with no playable episode as not available', () => {
    const item = shelfItemToWire(
      {
        kind: 'series',
        series: {
          id: 's1',
          tmdbId: 1399,
          title: 'Some Series',
          overview: '',
          firstAirYear: 2011,
          posterObjectId: null,
          backdropObjectId: null,
          watchedEpisodeCount: 0,
          totalEpisodeCount: 10,
          totalSizeBytes: 0n,
          createdAt: new Date(),
          addedAt: null,
        },
      },
      artUrl,
      imageUrl,
    )
    expect(item.item).toMatchObject({
      case: 'series',
      value: { id: 's1', available: false },
    })
  })
})
