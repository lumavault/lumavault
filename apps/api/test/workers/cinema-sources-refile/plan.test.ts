import {
  planSeasonRefile,
  type SeasonEpisode,
} from '#/workers/cinema-sources-refile/index.js'
import { describe, expect, it } from 'vitest'

const TITLES = [
  'Pilot',
  'The Bicycle Thief',
  'Come Fly with Me',
  'The Incident',
  'Coal Digger',
  'Run for Your Wife',
]

/** A season whose episodes hold the given file names, in episode order. Null is no file. */
function season(filenames: (string | null)[], fromJob = true): SeasonEpisode[] {
  return TITLES.map((title, i) => {
    const filename = filenames[i] ?? null
    return {
      id: `episode-${i + 1}`,
      episodeNumber: i + 1,
      title,
      file: filename ? { id: `file-${i + 1}`, filename, fromJob } : null,
    }
  })
}

const moves = (episodes: SeasonEpisode[]) =>
  planSeasonRefile(episodes).moves.map(
    ({ from, to }) => `${from.episodeNumber}>${to.episodeNumber}`,
  )

describe('planSeasonRefile', () => {
  it('moves the files of a disc-order pack to the episodes they name', () => {
    const plan = planSeasonRefile(
      season([
        'show.s01e01.Pilot.1080p.mkv',
        'show.s01e02.Run for Your Wife.1080p.mkv',
        'show.s01e03.The Bicycle Thief.1080p.mkv',
        'show.s01e04.Come Fly with Me.1080p.mkv',
        'show.s01e05.The Incident.1080p.mkv',
        'show.s01e06.Coal Digger.1080p.mkv',
      ]),
    )
    expect(plan.unclear).toBe(false)
    expect(plan.duplicates).toEqual([])
    expect(
      plan.moves.map(({ from, to }) => [from.episodeNumber, to.episodeNumber]),
    ).toEqual([
      [2, 6],
      [3, 2],
      [4, 3],
      [5, 4],
      [6, 5],
    ])
  })

  it('moves a file to an episode that has none', () => {
    expect(
      moves(season([null, null, 'show.s01e03.The Bicycle Thief.mkv'])),
    ).toEqual(['3>2'])
  })

  it('calls a misfiled file a duplicate when its episode keeps a file', () => {
    const plan = planSeasonRefile(
      season([
        null,
        'show.s01e02.Run for Your Wife.mkv',
        'show.s01e03.The Bicycle Thief.mkv',
        'Show.S01E04.1080p.WEB-DL.mkv',
        'show.s01e05.The Incident.mkv',
        'show.s01e06.Coal Digger.mkv',
      ]),
    )
    expect(
      plan.duplicates.map(({ from, to }) => [
        from.episodeNumber,
        to.episodeNumber,
      ]),
    ).toEqual([[5, 4]])
    expect(
      plan.moves.map(({ from, to }) => [from.episodeNumber, to.episodeNumber]),
    ).toEqual([
      [2, 6],
      [3, 2],
      [6, 5],
    ])
  })

  it('leaves untitled and rightly named files alone', () => {
    const plan = planSeasonRefile(
      season([
        'Show.S01E01.1080p.WEB-DL.mkv',
        'show.s01e02.The Bicycle Thief.mkv',
        'Show.S01E03.PROPER.1080p.mkv',
      ]),
    )
    expect(plan).toEqual({ moves: [], duplicates: [], unclear: false })
  })

  it('touches nothing when the kept file may be misfiled too', () => {
    // Pilot is one word, so the file named after it is not planned. It sits on the episode the
    // next file names, and deleting that one would lose the only copy of its episode.
    const plan = planSeasonRefile(
      season([
        null,
        'show.s01e02.Pilot.mkv',
        'show.s01e03.The Bicycle Thief.mkv',
      ]),
    )
    expect(plan).toEqual({ moves: [], duplicates: [], unclear: true })
  })

  it('keeps a hand upload over a misfiled download whatever its name', () => {
    const episodes = season([
      null,
      'my rip of the bicycle thief.mkv',
      'show.s01e03.The Bicycle Thief.mkv',
    ])
    episodes[1]!.file!.fromJob = false
    const plan = planSeasonRefile(episodes)
    expect(plan.unclear).toBe(false)
    expect(plan.duplicates.map(({ from }) => from.episodeNumber)).toEqual([3])
  })

  it('touches nothing when the kept file is named after a number title', () => {
    const episodes: SeasonEpisode[] = [
      ['33', 'show.s01e01.Bastille.Day.mkv'],
      ['Water Works', 'show.s01e02.33.1080p.mkv'],
      ['Bastille Day', 'show.s01e03.Water.Works.mkv'],
    ].map(([title, filename], i) => ({
      id: `episode-${i + 1}`,
      episodeNumber: i + 1,
      title: title!,
      file: { id: `file-${i + 1}`, filename: filename!, fromJob: true },
    }))
    expect(planSeasonRefile(episodes)).toEqual({
      moves: [],
      duplicates: [],
      unclear: true,
    })
  })

  it('never goes by a one-word title behind an article', () => {
    const episodes: SeasonEpisode[] = [
      ['Pilot', null],
      ['The Sub', 'Show.S01E02.1080p.WEB.mkv'],
      ['Field Trip', 'Show.S01E03.SUB.ITA.1080p.mkv'],
    ].map(([title, filename], i) => ({
      id: `episode-${i + 1}`,
      episodeNumber: i + 1,
      title: title!,
      file: filename ? { id: `file-${i + 1}`, filename, fromJob: true } : null,
    }))
    expect(planSeasonRefile(episodes)).toEqual({
      moves: [],
      duplicates: [],
      unclear: false,
    })
  })

  it('moves a file named after a longer title that starts with its own', () => {
    const episodes: SeasonEpisode[] = [
      ['Field Trip', 'show.s01e01.Field.Trip.Two.mkv'],
      ['Field Trip Two', null],
    ].map(([title, filename], i) => ({
      id: `episode-${i + 1}`,
      episodeNumber: i + 1,
      title: title!,
      file: filename ? { id: `file-${i + 1}`, filename, fromJob: true } : null,
    }))
    expect(moves(episodes)).toEqual(['1>2'])
  })

  it('leaves the second part of a two-part episode alone', () => {
    const episodes: SeasonEpisode[] = [
      ['Dark Water', 'Show.S01E01.Dark.Water.1080p.BluRay.mkv'],
      ['Dark Water (2)', 'Show.S01E02.Dark.Water.Part.2.1080p.BluRay.mkv'],
      ['Home Again', 'Show.S01E03.Home.Again.1080p.BluRay.mkv'],
    ].map(([title, filename], i) => ({
      id: `episode-${i + 1}`,
      episodeNumber: i + 1,
      title: title!,
      file: { id: `file-${i + 1}`, filename: filename!, fromJob: true },
    }))
    expect(planSeasonRefile(episodes)).toEqual({
      moves: [],
      duplicates: [],
      unclear: false,
    })
  })

  it('touches nothing when the kept file opens with a bare number', () => {
    const episodes: SeasonEpisode[] = [
      ['Old Friends', 'Show.S03E04.1000.Days.1080p.BluRay.mkv'],
      ['1,000 Days', 'Show.S03E05.Old.Friends.1080p.BluRay.mkv'],
    ].map(([title, filename], i) => ({
      id: `episode-${i + 1}`,
      episodeNumber: i + 1,
      title: title!,
      file: { id: `file-${i + 1}`, filename: filename!, fromJob: true },
    }))
    expect(planSeasonRefile(episodes)).toEqual({
      moves: [],
      duplicates: [],
      unclear: true,
    })
  })

  it('never goes by a one-word title, which can be a release tag', () => {
    const plan = planSeasonRefile(
      season(['show.s01e01.Pilot.mkv', 'show.s01e02.Pilot.mkv']),
    )
    expect(plan).toEqual({ moves: [], duplicates: [], unclear: false })
  })

  it('leaves a file no download job made alone', () => {
    const plan = planSeasonRefile(
      season([null, 'show.s01e02.Run for Your Wife.mkv'], false),
    )
    expect(plan).toEqual({ moves: [], duplicates: [], unclear: false })
  })

  it('touches nothing when two files name the same episode', () => {
    const plan = planSeasonRefile(
      season([
        'show.s01e01.Coal Digger.mkv',
        'show.s01e02.Coal Digger.mkv',
        'show.s01e03.The Bicycle Thief.mkv',
      ]),
    )
    expect(plan).toEqual({ moves: [], duplicates: [], unclear: true })
  })
})
