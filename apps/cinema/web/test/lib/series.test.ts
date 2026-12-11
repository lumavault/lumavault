import { nextEpisode, sortedSeasons } from '#/lib/series'
import { partWatched, watched } from '#test/support/cinema-progress'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import { describe, expect, it } from 'vitest'

const show = { id: 's-show', title: 'Show' }

describe('nextEpisode', () => {
  it('starts at the first episode when nothing is watched', () => {
    const series = makeFullSeries(show, [
      makeEpisode(2, 1),
      makeEpisode(1, 2),
      makeEpisode(1, 1),
    ])
    expect(nextEpisode(series)).toMatchObject({
      episode: { id: 'e-1-1' },
      resume: false,
    })
  })

  it('resumes the episode most recently left part way through', () => {
    const series = makeFullSeries(show, [
      makeEpisode(1, 1, { progress: partWatched(1_000n) }),
      makeEpisode(1, 2, { progress: watched() }),
      makeEpisode(2, 4, { progress: partWatched(2_000n) }),
    ])
    expect(nextEpisode(series)).toMatchObject({
      episode: { id: 'e-2-4' },
      resume: true,
    })
  })

  it('plays the episode after the last finished one', () => {
    const series = makeFullSeries(show, [
      makeEpisode(1, 1, { progress: watched() }),
      makeEpisode(1, 2),
      makeEpisode(1, 3, { progress: watched() }),
      makeEpisode(2, 1),
    ])
    expect(nextEpisode(series)).toMatchObject({
      episode: { id: 'e-2-1' },
      resume: false,
    })
  })

  it('starts over once everything is watched', () => {
    const series = makeFullSeries(show, [
      makeEpisode(1, 1, { progress: watched() }),
      makeEpisode(1, 2, { progress: watched() }),
    ])
    expect(nextEpisode(series)?.episode.id).toBe('e-1-1')
  })

  it('is undefined for a series with no episodes', () => {
    expect(nextEpisode(makeFullSeries(show, []))).toBeUndefined()
  })
})

describe('sortedSeasons', () => {
  it('puts specials after the numbered seasons', () => {
    const series = makeFullSeries(show, [
      makeEpisode(0, 1),
      makeEpisode(2, 1),
      makeEpisode(1, 1),
    ])
    expect(sortedSeasons(series).map((season) => season.seasonNumber)).toEqual([
      1, 2, 0,
    ])
  })
})
