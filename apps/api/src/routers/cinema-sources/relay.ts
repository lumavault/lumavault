import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import {
  CinemaSourcesService,
  RelayPlaybackState,
  type GetRelayPlaybackResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { signRelayTicket } from '#/auth/tickets.js'
import { getLatestDownloadJobs } from '#/data/cinema/download-job/get-download-job.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type {
  DownloadJobRow,
  DownloadTarget,
} from '#/data/cinema/download-job/types.js'
import { getEpisodeIdByTmdbIds } from '#/data/cinema/episode/get-episode.js'
import { getOriginalMediaFileByTarget } from '#/data/cinema/media-file/get-media-file.js'
import { getMovieIdByTmdbId } from '#/data/cinema/movie/get-movie.js'
import { listActiveSubtitleTracksByMediaFileId } from '#/data/cinema/subtitle/get-subtitle.js'
import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import type { DbOrTx } from '#/db/index.js'
import {
  createMediaUrlSigner,
  playableRefToWire,
  requireCinemaAccess,
  subtitleTrackToWire,
  type MediaUrlSigner,
} from '#/routers/cinema/convert.js'
import type { ApiModule } from '#/server/modules.js'

import { RELAY_KEEP_AFTER_FINISH_MS } from './constants.js'
import {
  noRelayPlaybackError,
  relayStreamFormatToWire,
  requestModeToWire,
  sourceTargetFromWire,
  viewerPercentFor,
  viewerStepFor,
  type RelayStreamFormatValue,
} from './convert.js'

type RelayState = 'none' | 'preparing' | 'still_preparing' | 'ready'

/**
 * What a viewer sees for a title's newest job. A Play now or Wait for quality job is preparing
 * until the relay
 * serves it, still preparing while the relay reports a stall, and stays watchable for as long
 * as the relay keeps the file after the download finishes.
 */
export function relayState(
  job: DownloadJobRow | undefined,
  now: Date,
): RelayState {
  if (!job || !isRelayMode(job.mode)) {
    return 'none'
  }
  switch (job.status) {
    case 'queued':
      return 'preparing'
    case 'downloading':
      if (!job.servingStartedAt) {
        return 'preparing'
      }
      return job.stalledAt ? 'still_preparing' : 'ready'
    case 'ready':
      return job.servingStartedAt &&
        now.getTime() - job.updatedAt.getTime() < RELAY_KEEP_AFTER_FINISH_MS
        ? 'ready'
        : 'none'
    default:
      return 'none'
  }
}

/** The relay address for one job, with the viewer's ticket in the query string. */
export function relayStreamUrl(
  relayUrl: string,
  jobId: string,
  format: RelayStreamFormatValue,
  ticket: string,
): string {
  const path = format === 'hls' ? 'index.m3u8' : 'stream'
  const url = new URL(`/v1/jobs/${encodeURIComponent(jobId)}/${path}`, relayUrl)
  url.searchParams.set('token', ticket)
  return url.toString()
}

// The library movie or episode the job added when it started serving.
async function getLibraryTarget(
  db: DbOrTx,
  target: DownloadTarget,
): Promise<WatchProgressTarget | undefined> {
  if (target.kind === 'movie') {
    const id = await getMovieIdByTmdbId(db, target.tmdbMovieId)
    return id ? { kind: 'movie', id } : undefined
  }
  const id = await getEpisodeIdByTmdbIds(db, target)
  return id ? { kind: 'episode', id } : undefined
}

// Subtitles exist only once the finished download is in the library with its tracks attached.
async function getLibrarySubtitles(
  db: DbOrTx,
  target: WatchProgressTarget | undefined,
  signMediaUrl: MediaUrlSigner,
) {
  if (!target) {
    return []
  }
  const lookup = await getOriginalMediaFileByTarget(db, target)
  if (lookup.status !== 'ok') {
    return []
  }
  const tracks = await listActiveSubtitleTracksByMediaFileId(
    db,
    lookup.source.file.id,
  )
  return tracks.map((track) =>
    subtitleTrackToWire(track, signMediaUrl(track.objectId)),
  )
}

export const module: ApiModule = {
  name: 'cinema-sources-relay',
  rpc(router, ctx) {
    const signMediaUrl = createMediaUrlSigner(ctx)

    router.rpc(
      CinemaSourcesService.method.getRelayPlayback,
      async (
        req,
        call,
      ): Promise<MessageInitShape<typeof GetRelayPlaybackResponseSchema>> => {
        // Anyone who can request the title may watch its relay job; no request row needed.
        const { viewer } = await requireCinemaAccess(call, ctx)
        const target = sourceTargetFromWire(req.target)
        const [job] = await getLatestDownloadJobs(ctx.db, [target])
        const now = new Date()
        const state = relayState(job, now)
        if (state === 'none' || !job) {
          throw noRelayPlaybackError()
        }
        const running = {
          step: viewerStepFor(job),
          percent: viewerPercentFor(job),
          mode: requestModeToWire(job.mode),
        }
        if (state === 'preparing') {
          return { state: RelayPlaybackState.PREPARING, ...running }
        }
        const libraryTarget = await getLibraryTarget(ctx.db, target)
        const libraryRef = libraryTarget && playableRefToWire(libraryTarget)
        if (state === 'still_preparing') {
          return {
            state: RelayPlaybackState.STILL_PREPARING,
            libraryTarget: libraryRef,
            ...running,
          }
        }
        const format = job.servingFormat!
        const signed = signRelayTicket(
          ctx.config.relaySecret,
          { jobId: job.id, userId: viewer.userId },
          now,
        )
        return {
          state: RelayPlaybackState.READY,
          stream: {
            url: relayStreamUrl(
              ctx.config.relayUrl,
              job.id,
              format,
              signed.ticket,
            ),
            expiresAt: timestampFromDate(signed.expiresAt),
            format: relayStreamFormatToWire(format),
          },
          libraryTarget: libraryRef,
          subtitles: await getLibrarySubtitles(
            ctx.db,
            libraryTarget,
            signMediaUrl,
          ),
          ...running,
        }
      },
    )
  },
}
