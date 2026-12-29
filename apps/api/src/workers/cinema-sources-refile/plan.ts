import {
  titleAfterEpisodeMarker,
  type MarkerTitle,
} from '#/lib/addons/index.js'

/** One episode of a season and the original file stored on it. */
export interface SeasonEpisode {
  id: string
  episodeNumber: number
  title: string
  file: { id: string; filename: string; fromJob: boolean } | null
}

export interface SeasonRefilePlan {
  /** Files to move to the episode their name gives. */
  moves: { from: SeasonEpisode; to: SeasonEpisode }[]
  /** Misfiled files (from) whose own episode (to) keeps a file, so they are second copies. */
  duplicates: { from: SeasonEpisode; to: SeasonEpisode }[]
  /** True when the file names cannot be trusted, so nothing in the season is safe to touch. */
  unclear: boolean
}

/**
 * Decides where the downloaded files of one season belong, from the episode title in each file
 * name. A pack numbered in disc order stores its files one episode off, and the title is the
 * only thing that says so.
 */
export function planSeasonRefile(season: SeasonEpisode[]): SeasonRefilePlan {
  const none = { moves: [], duplicates: [] }
  const titles = season.map((episode) => episode.title)
  // What each downloaded file's name says. A file nobody downloaded was matched by hand, and
  // the hand match wins, so its name is not read.
  const read = new Map<SeasonEpisode, MarkerTitle>()
  for (const episode of season) {
    if (episode.file?.fromJob) {
      read.set(episode, titleAfterEpisodeMarker(episode.file.filename, titles))
    }
  }

  const wants = new Map<SeasonEpisode, SeasonEpisode>()
  season.forEach((episode, index) => {
    const name = read.get(episode)
    // Only a title of two words or more that one other episode alone carries moves a file. A
    // one-word title can be a release tag such as a language, or a number.
    if (
      name?.kind === 'title' &&
      name.indexes.length === 1 &&
      name.indexes[0] !== index &&
      name.wordCount > 1
    ) {
      wants.set(episode, season[name.indexes[0]!]!)
    }
  })
  const targets = [...wants.values()]
  if (new Set(targets).size !== targets.length) {
    return { ...none, unclear: true }
  }

  // A kept file proves its episode is covered only when it is a hand match, or its name gives
  // that episode's title or no title. Any other name may be a misfiled file of the same pack.
  const trusted = (episode: SeasonEpisode) => {
    const name = read.get(episode)
    return (
      !name ||
      name.kind === 'none' ||
      (name.kind === 'title' && name.indexes.includes(season.indexOf(episode)))
    )
  }
  const plan: SeasonRefilePlan = { moves: [], duplicates: [], unclear: false }
  for (const [from, to] of wants) {
    // A target whose file is itself leaving is free by the time this one arrives.
    if (to.file && !wants.has(to)) {
      if (!trusted(to)) {
        return { ...none, unclear: true }
      }
      plan.duplicates.push({ from, to })
    } else {
      plan.moves.push({ from, to })
    }
  }
  return plan
}
