import { timestampMs } from '@bufbuild/protobuf/wkt'
import type {
  Episode,
  Season,
  Series,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { canResume } from '#/lib/progress'

export interface NextEpisode {
  episode: Episode
  resume: boolean
}

// Season 0 holds specials, so it goes after the numbered seasons.
export function seasonOrder(seasonNumber: number): number {
  return seasonNumber === 0 ? Number.MAX_SAFE_INTEGER : seasonNumber
}

export function sortedSeasons(series: Series): Season[] {
  return [...series.seasons]
    .sort((a, b) => seasonOrder(a.seasonNumber) - seasonOrder(b.seasonNumber))
    .map((season) => ({
      ...season,
      episodes: [...season.episodes].sort(
        (a, b) => a.episodeNumber - b.episodeNumber,
      ),
    }))
}

export function seasonLabel(seasonNumber: number): string {
  return seasonNumber === 0 ? 'Specials' : `Season ${seasonNumber}`
}

function lastWatchedAt(episode: Episode): number {
  return episode.progress?.updatedAt
    ? timestampMs(episode.progress.updatedAt)
    : 0
}

// What the series Play button plays: the episode most recently left part way through,
// else the first episode after the last finished one, else the very first episode.
export function nextEpisode(series: Series): NextEpisode | undefined {
  const episodes = sortedSeasons(series).flatMap((season) => season.episodes)

  let resumable: Episode | undefined
  for (const episode of episodes) {
    if (
      canResume(episode.progress) &&
      (!resumable || lastWatchedAt(episode) > lastWatchedAt(resumable))
    ) {
      resumable = episode
    }
  }
  if (resumable) {
    return { episode: resumable, resume: true }
  }

  const lastFinished = episodes.findLastIndex(
    (episode) => episode.progress?.finished,
  )
  const episode = episodes[lastFinished + 1] ?? episodes[0]
  return episode ? { episode, resume: false } : undefined
}
