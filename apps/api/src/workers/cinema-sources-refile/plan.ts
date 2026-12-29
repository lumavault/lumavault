import { namesEpisodeOrNoTitle, namesOtherEpisode } from '#/lib/addons/index.js'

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

/** The other episodes of the season whose title follows the episode marker in the file name. */
function namedEpisodes(
  episode: SeasonEpisode,
  season: SeasonEpisode[],
): SeasonEpisode[] {
  const file = episode.file
  // A file nobody downloaded was matched by hand, and the hand match wins.
  if (!file?.fromJob) {
    return []
  }
  return season.filter(
    (other) =>
      other !== episode &&
      // A one-word title can be a release tag such as a language, and this pass deletes files.
      other.title.trim().split(/\s+/).length > 1 &&
      namesOtherEpisode([file.filename], {
        wanted: episode.title,
        others: [other.title],
      }),
  )
}

/**
 * Decides where the downloaded files of one season belong, from the episode title in each file
 * name. A pack numbered in disc order stores its files one episode off, and the title is the
 * only thing that says so.
 */
export function planSeasonRefile(season: SeasonEpisode[]): SeasonRefilePlan {
  const none = { moves: [], duplicates: [] }
  const wants = new Map<SeasonEpisode, SeasonEpisode>()
  for (const episode of season) {
    const named = namedEpisodes(episode, season)
    if (named.length > 1) {
      return { ...none, unclear: true }
    }
    if (named[0]) {
      wants.set(episode, named[0])
    }
  }
  const targets = [...wants.values()]
  if (new Set(targets).size !== targets.length) {
    return { ...none, unclear: true }
  }

  const plan: SeasonRefilePlan = { moves: [], duplicates: [], unclear: false }
  for (const [from, to] of wants) {
    // A target whose file is itself leaving is free by the time this one arrives.
    if (to.file && !wants.has(to)) {
      // A kept download whose name gives some other words may be a misfiled file of the same
      // pack with a title this check could not place, so it proves nothing.
      if (
        to.file.fromJob &&
        !namesEpisodeOrNoTitle(to.file.filename, to.title)
      ) {
        return { ...none, unclear: true }
      }
      plan.duplicates.push({ from, to })
    } else {
      plan.moves.push({ from, to })
    }
  }
  return plan
}
