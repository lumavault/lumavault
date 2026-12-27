import type { PlayableMovie } from '#/data/cinema/movie/types.js'
import type { PlayableSeriesSummary } from '#/data/cinema/series/types.js'
import type { CatalogEntry } from '#/routers/cinema/home-convert.js'
import { buildHeroes } from '#/routers/cinema/home-hero.js'
import { describe, expect, it } from 'vitest'

function movie(id: string, backdrop = false): CatalogEntry {
  return {
    kind: 'movie',
    movie: {
      id,
      backdropObjectId: backdrop ? `obj-${id}` : null,
    } as PlayableMovie,
  }
}

function series(id: string, backdrop = false): CatalogEntry {
  return {
    kind: 'series',
    series: {
      id,
      backdropObjectId: backdrop ? `obj-${id}` : null,
    } as PlayableSeriesSummary,
  }
}

const ids = (entries: CatalogEntry[]) =>
  entries.map((entry) =>
    entry.kind === 'movie' ? `m:${entry.movie.id}` : `s:${entry.series.id}`,
  )

const empty = { myList: [], becauseYouWatched: [], genre: [] }

describe('buildHeroes', () => {
  it('takes one title per source in order, then fills from Recently Added', () => {
    const heroes = buildHeroes({
      recentlyAdded: [movie('r1'), movie('r2'), movie('r3'), movie('r4')],
      myList: [series('l1')],
      becauseYouWatched: [movie('b1')],
      genre: [movie('g1')],
    })
    expect(ids(heroes)).toEqual(['m:r1', 's:l1', 'm:b1', 'm:g1', 'm:r2'])
  })

  it('prefers a title with a backdrop and never repeats a title', () => {
    const heroes = buildHeroes({
      recentlyAdded: [movie('a'), movie('b', true), movie('c')],
      // b is already picked, so My List takes its first unpicked title with a backdrop.
      myList: [movie('b', true), movie('a'), series('x', true)],
      // b is picked, so the first unpicked title is taken without a backdrop.
      becauseYouWatched: [movie('a'), movie('b', true)],
      genre: [],
    })
    expect(ids(heroes)).toEqual(['m:b', 's:x', 'm:a', 'm:c'])
  })

  it('shows up to 5 Recently Added titles for a viewer with no history', () => {
    const recentlyAdded = ['1', '2', '3', '4', '5', '6'].map((id) => movie(id))
    expect(ids(buildHeroes({ recentlyAdded, ...empty }))).toEqual([
      'm:1',
      'm:2',
      'm:3',
      'm:4',
      'm:5',
    ])
    expect(buildHeroes({ recentlyAdded: [], ...empty })).toEqual([])
  })

  it('takes the series and movie with the same ID as different titles', () => {
    const heroes = buildHeroes({
      recentlyAdded: [movie('same')],
      myList: [series('same')],
      becauseYouWatched: [],
      genre: [],
    })
    expect(ids(heroes)).toEqual(['m:same', 's:same'])
  })

  it('never picks an outside title from Because you watched', () => {
    const outside = {
      kind: 'outsideTitle' as const,
      title: {
        kind: 'movie' as const,
        tmdbId: 7,
        title: 'Outside',
        overview: '',
        releaseYear: null,
        posterPath: null,
        backdropPath: 'backdrop.jpg',
      },
    }
    const heroes = buildHeroes({
      ...empty,
      recentlyAdded: [],
      becauseYouWatched: [outside, movie('a')],
    })
    expect(ids(heroes)).toEqual(['m:a'])
  })
})
