// Serves GetTitleSeason: one season of a series page, stored episodes from the library and missing
// ones from TMDB, so a page loads TMDB only for the season it opens.
import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getLibraryEpisodesBySeriesId } from '#/data/cinema/episode/get-episode.js'
import {
  getMyAutoQueuedEpisodes,
  getMyLatestRequestedJobs,
} from '#/data/cinema/request/get-request.js'
import { getLibrarySeriesByTmdbId } from '#/data/cinema/series/get-series-page.js'
import {
  nonNegativeIntSchema,
  parseInput,
  positiveIntSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import { fetchSeason } from '#/services/cinema-titles/index.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import { createArtUrlSigner, requireCinemaAccess } from './convert.js'
import {
  mergeSeason,
  seasonEntryJobKey,
  seasonEntryToWire,
} from './title-season-convert.js'

const tmdbSeriesIdSchema = positiveIntSchema('tmdb_series_id')
const seasonNumberSchema = nonNegativeIntSchema('season_number')

export const module: ApiModule = {
  name: 'cinema-title-season',
  rpc(router, ctx) {
    const artUrl = createArtUrlSigner(ctx)
    const imageUrl = createCatalogImageUrlSigner(ctx)

    router.rpc(CinemaService.method.getTitleSeason, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const tmdbSeriesId = parseInput(tmdbSeriesIdSchema, req.tmdbSeriesId)
      const seasonNumber = parseInput(seasonNumberSchema, req.seasonNumber)
      const [series, tmdb] = await Promise.all([
        getLibrarySeriesByTmdbId(ctx.db, tmdbSeriesId, viewer.userId),
        fetchSeason(ctx, tmdbSeriesId, seasonNumber),
      ])
      const stored = series
        ? await getLibraryEpisodesBySeriesId(ctx.db, series.id, viewer.userId)
        : []
      const entries = mergeSeason(stored, seasonNumber, tmdb)
      if (entries.length === 0 && tmdb === null) {
        throw new ConnectError('season not found', Code.NotFound)
      }
      // A playable episode is playable whatever its jobs say, so only the rest need a lookup.
      const [jobs, autoQueued] = await Promise.all([
        getMyLatestRequestedJobs(
          ctx.db,
          viewer.userId,
          entries
            .filter((e) => !('stored' in e) || e.stored.addedAt === null)
            .map((e) => ({
              kind: 'episode' as const,
              tmdbSeriesId,
              ...seasonEntryJobKey(e, seasonNumber),
            })),
        ),
        getMyAutoQueuedEpisodes(ctx.db, viewer.userId, tmdbSeriesId),
      ])
      const key = (e: {
        seasonNumber: number | null
        episodeNumber: number | null
      }) => `${e.seasonNumber}:${e.episodeNumber}`
      const jobByKey = new Map(jobs.map((job) => [key(job), job]))
      // A request filed under an unplayable stored episode's numbers is that episode's, even when
      // TMDB has since put a different episode at those numbers.
      const storedKeys = new Set(
        entries
          .filter((e) => 'stored' in e && e.stored.addedAt === null)
          .map((e) => key(seasonEntryJobKey(e, seasonNumber))),
      )
      const autoKeys = new Set(autoQueued.map(key))
      const episodes = entries.map((entry) => {
        const k = key(seasonEntryJobKey(entry, seasonNumber))
        const own = 'stored' in entry || !storedKeys.has(k)
        const job = own ? jobByKey.get(k) : undefined
        // The label stays once the episode is in the library, until the viewer finishes it.
        const finished = 'stored' in entry && entry.stored.progress?.finished
        return {
          ...seasonEntryToWire(entry, seasonNumber, job, artUrl, imageUrl),
          autoQueued: own && autoKeys.has(k) && !finished,
        }
      })
      return { seasonNumber, episodes, checked: tmdb !== undefined }
    })
  },
}
