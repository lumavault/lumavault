// Title details and play events shared by GetPlayback and StartDownload. Registers no RPCs.
import type { MessageInitShape } from '@bufbuild/protobuf'
import type { GetPlaybackResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  getEpisodeSeriesId,
  getPlayableEpisodesBySeriesId,
} from '#/data/cinema/episode/get-episode.js'
import { getPlayableMovieById } from '#/data/cinema/movie/get-movie.js'
import { createPlaybackEvent } from '#/data/cinema/playback-event/create-playback-event.js'
import type { CreatePlaybackEventInput } from '#/data/cinema/playback-event/types.js'
import { getPlayableSeriesById } from '#/data/cinema/series/get-series.js'
import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import type { DbOrTx } from '#/db/index.js'
import { log } from '#/lib/logger.js'

import {
  episodeToWire,
  movieToWire,
  seriesSummaryToWire,
  type ArtUrlSigner,
} from './convert.js'

export type PlayingInfo = Pick<
  MessageInitShape<typeof GetPlaybackResponseSchema>,
  'movie' | 'series' | 'episode' | 'nextEpisode'
>

/** Describes what is playing for the player's title, and which episode comes next. */
export async function getPlayingInfo(
  db: DbOrTx,
  target: WatchProgressTarget,
  userId: string,
  artUrl: ArtUrlSigner,
): Promise<PlayingInfo> {
  if (target.kind === 'movie') {
    const movie = await getPlayableMovieById(db, target.id, userId)
    return { movie: movie ? movieToWire(movie, artUrl) : undefined }
  }
  const seriesId = await getEpisodeSeriesId(db, target.id)
  if (!seriesId) {
    return {}
  }
  const [series, episodes] = await Promise.all([
    getPlayableSeriesById(db, seriesId, userId),
    getPlayableEpisodesBySeriesId(db, seriesId, userId),
  ])
  const index = episodes.findIndex((episode) => episode.id === target.id)
  const episode = episodes[index]
  const next = index >= 0 ? episodes[index + 1] : undefined
  return {
    series: series ? seriesSummaryToWire(series, artUrl) : undefined,
    episode: episode ? episodeToWire(episode, artUrl) : undefined,
    nextEpisode: next ? episodeToWire(next, artUrl) : undefined,
  }
}

// Eviction reads these events to protect recently linked files, but a failed write must
// never cost the viewer their playback or download, so it is logged and swallowed.
export async function logPlaybackEvent(
  db: DbOrTx,
  input: CreatePlaybackEventInput,
): Promise<void> {
  try {
    await createPlaybackEvent(db, input)
  } catch (err) {
    log().error(
      { err, kind: input.kind, media_file_id: input.mediaFileId },
      'failed to log cinema playback event',
    )
  }
}
