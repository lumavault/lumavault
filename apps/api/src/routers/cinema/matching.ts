import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { listAudioTrackObjectIdsByMediaFileIds } from '#/data/cinema/audio/get-audio-tracks.js'
import {
  getMediaFileById,
  getOriginalMediaFileByTarget,
} from '#/data/cinema/media-file/get-media-file.js'
import { linkMediaFileToTarget } from '#/data/cinema/media-file/update-media-file.js'
import { getPlayableMovieIdsByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { getPlayableSeriesIdsByTmdbIds } from '#/data/cinema/series/get-series.js'
import type { DbOrTx } from '#/db/index.js'
import { requireSuperAdmin } from '#/guards.js'
import type { TmdbSearchResult } from '#/lib/tmdb/index.js'
import {
  nonNegativeIntSchema,
  parseInput,
  positiveIntSchema,
  requiredUuidSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import {
  fetchCatalogTarget,
  resolveTmdb,
  upsertCatalogTarget,
} from '#/services/cinema-library/index.js'

import { createCatalogImageUrlSigner } from './catalog-images.js'
import {
  catalogKindFromWire,
  catalogSearchResultToWire,
  catalogSeasonToWire,
  catalogSeriesToWire,
  matchTargetFromWire,
  mediaFileToWire,
  releaseObjectsBestEffort,
  requireCinemaAccess,
  withCatalogErrors,
} from './convert.js'

const mediaFileIdSchema = requiredUuidSchema('media_file_id')
const tmdbSeriesIdSchema = positiveIntSchema('tmdb_series_id')
const seasonNumberSchema = nonNegativeIntSchema('season_number')

/** Library IDs of search hits that are playable in the library, keyed by kind and TMDB ID. */
async function libraryIdsFor(
  db: DbOrTx,
  results: TmdbSearchResult[],
): Promise<(result: TmdbSearchResult) => string | undefined> {
  const tmdbIdsOf = (kind: TmdbSearchResult['kind']) =>
    results.filter((r) => r.kind === kind).map((r) => r.tmdbId)
  const [movies, series] = await Promise.all([
    getPlayableMovieIdsByTmdbIds(db, tmdbIdsOf('movie')),
    getPlayableSeriesIdsByTmdbIds(db, tmdbIdsOf('series')),
  ])
  return (r) => (r.kind === 'movie' ? movies : series).get(r.tmdbId)
}

export const module: ApiModule = {
  name: 'cinema-matching',
  rpc(router, ctx) {
    const imageUrl = createCatalogImageUrlSigner(ctx)

    router.rpc(CinemaService.method.searchCatalog, async (req, call) => {
      await requireCinemaAccess(call, ctx)
      const kind = catalogKindFromWire(req.kind)
      const tmdb = resolveTmdb(ctx)
      const results = await withCatalogErrors(() =>
        tmdb.search(req.query, kind),
      )
      const libraryId = await libraryIdsFor(ctx.db, results)
      return {
        results: results.map((r) =>
          catalogSearchResultToWire(r, libraryId(r), imageUrl),
        ),
      }
    })

    router.rpc(CinemaService.method.getCatalogSeries, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const tmdbSeriesId = parseInput(tmdbSeriesIdSchema, req.tmdbSeriesId)
      const tmdb = resolveTmdb(ctx)
      const series = await withCatalogErrors(() => tmdb.getSeries(tmdbSeriesId))
      if (!series) {
        throw new ConnectError('catalog series not found', Code.NotFound)
      }
      return catalogSeriesToWire(series)
    })

    router.rpc(CinemaService.method.getCatalogSeason, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const tmdbSeriesId = parseInput(tmdbSeriesIdSchema, req.tmdbSeriesId)
      const seasonNumber = parseInput(seasonNumberSchema, req.seasonNumber)
      const tmdb = resolveTmdb(ctx)
      const season = await withCatalogErrors(() =>
        tmdb.getSeason(tmdbSeriesId, seasonNumber),
      )
      if (!season) {
        throw new ConnectError('catalog season not found', Code.NotFound)
      }
      return catalogSeasonToWire(season, createCatalogImageUrlSigner(ctx))
    })

    router.rpc(CinemaService.method.matchMediaFile, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const mediaFileId = parseInput(mediaFileIdSchema, req.mediaFileId)
      const target = matchTargetFromWire(req.target)

      const existing = await getMediaFileById(ctx.db, mediaFileId)
      if (!existing) {
        throw new ConnectError('media file not found', Code.NotFound)
      }

      const tmdb = resolveTmdb(ctx)
      const fetched = await fetchCatalogTarget(tmdb, target)

      const outcome = await ctx.db.transaction(async (tx) => {
        const linkTarget = await upsertCatalogTarget(tx, fetched)
        const currentTarget =
          linkTarget.kind === 'movie'
            ? { kind: 'movie' as const, id: linkTarget.movieId }
            : { kind: 'episode' as const, id: linkTarget.episodeId }
        const previousOriginal = await getOriginalMediaFileByTarget(
          tx,
          currentTarget,
        )
        const replacedAudioObjectIds =
          previousOriginal.status === 'ok' &&
          previousOriginal.source.file.id !== mediaFileId
            ? await listAudioTrackObjectIdsByMediaFileIds(tx, [
                previousOriginal.source.file.id,
              ])
            : []

        const linked = await linkMediaFileToTarget(tx, {
          mediaFileId,
          target: linkTarget,
          replaceExisting: true,
        })
        if (linked.status !== 'linked') {
          return null
        }
        const details = await getMediaFileById(tx, mediaFileId)
        return details
          ? {
              details,
              replacedObjectId: linked.replacedObjectId,
              replacedHlsVideoObjectId: linked.replacedHlsVideoObjectId,
              replacedSubtitleObjectIds: linked.replacedSubtitleObjectIds,
              replacedAudioObjectIds: linked.replacedObjectId
                ? replacedAudioObjectIds
                : [],
            }
          : null
      })

      if (!outcome) {
        throw new ConnectError('media file not found', Code.NotFound)
      }

      // Release replaced objects only after the database swap commits so no live row ever
      // points at a deleted Gateway object.
      const toRelease = [
        ...(outcome.replacedObjectId ? [outcome.replacedObjectId] : []),
        ...(outcome.replacedHlsVideoObjectId
          ? [outcome.replacedHlsVideoObjectId]
          : []),
        ...outcome.replacedSubtitleObjectIds,
        ...outcome.replacedAudioObjectIds,
      ]
      if (toRelease.length > 0) {
        await releaseObjectsBestEffort(ctx, toRelease)
      }

      return {
        file: mediaFileToWire(outcome.details),
        replacedExisting: outcome.replacedObjectId !== null,
      }
    })
  },
}
