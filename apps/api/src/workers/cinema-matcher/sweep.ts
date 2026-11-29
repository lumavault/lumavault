import { upsertEpisode } from '#/data/cinema/episode/upsert-episode.js'
import { getMediaFilePage } from '#/data/cinema/media-file/get-media-file.js'
import { linkMediaFileToTarget } from '#/data/cinema/media-file/update-media-file.js'
import { upsertMovie } from '#/data/cinema/movie/upsert-movie.js'
import { upsertSeries } from '#/data/cinema/series/upsert-series.js'
import type { PageCursor } from '#/data/sql.js'
import {
  createTmdbClient,
  TmdbError,
  type TmdbMediaKind,
} from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'

import { MATCH_BATCH_SIZE } from './constants.js'
import type {
  MatchSweepOptions,
  MatchSweepSummary,
  ParsedMediaFilename,
  SweepTmdbCache,
} from './types.js'
import {
  createSweepTmdbCache,
  parseMediaFilename,
  pickConfidentCatalogHit,
} from './utils.js'

async function tryMatchOneFile(
  ctx: Pick<ModuleContext, 'db'>,
  tmdb: SweepTmdbCache,
  mediaFileId: string,
  parsed: ParsedMediaFilename,
): Promise<'matched' | 'uncertain' | 'unchanged'> {
  const kind: TmdbMediaKind = parsed.kind === 'movie' ? 'movie' : 'series'
  const results = await tmdb.search(parsed.title, kind)
  const hit = pickConfidentCatalogHit(results, parsed)
  if (!hit) {
    return 'uncertain'
  }

  if (parsed.kind === 'movie') {
    const movie = await tmdb.getMovie(hit.tmdbId)
    if (!movie) {
      return 'uncertain'
    }
    const linked = await ctx.db.transaction(async (tx) => {
      const row = await upsertMovie(tx, movie)
      return linkMediaFileToTarget(tx, {
        mediaFileId,
        target: { kind: 'movie', movieId: row.id },
        replaceExisting: false,
        onlyIfUnmatched: true,
      })
    })
    if (linked.status === 'linked') return 'matched'
    return linked.status === 'target_occupied' ? 'uncertain' : 'unchanged'
  }

  const [series, season] = await Promise.all([
    tmdb.getSeries(hit.tmdbId),
    tmdb.getSeason(hit.tmdbId, parsed.seasonNumber),
  ])
  if (!series || !season) {
    return 'uncertain'
  }
  const episode = season.episodes.find(
    (ep) => ep.episodeNumber === parsed.episodeNumber,
  )
  if (!episode) {
    return 'uncertain'
  }

  const linked = await ctx.db.transaction(async (tx) => {
    const seriesRow = await upsertSeries(tx, series)
    const episodeRow = await upsertEpisode(tx, {
      seriesId: seriesRow.id,
      tmdbId: episode.tmdbId,
      seasonNumber: season.seasonNumber,
      episodeNumber: episode.episodeNumber,
      title: episode.title,
      overview: episode.overview,
      runtimeMinutes: episode.runtimeMinutes,
      airDate: episode.airDate,
      stillPath: episode.stillPath,
    })
    return linkMediaFileToTarget(tx, {
      mediaFileId,
      target: { kind: 'episode', episodeId: episodeRow.id },
      replaceExisting: false,
      onlyIfUnmatched: true,
    })
  })
  if (linked.status === 'linked') return 'matched'
  return linked.status === 'target_occupied' ? 'uncertain' : 'unchanged'
}

/** Runs one pass over unmatched media files, linking confident TMDB hits and leaving uncertain ones alone. */
export async function matchUnmatchedMediaFiles(
  ctx: Pick<ModuleContext, 'db' | 'config' | 'tmdb'>,
  options: MatchSweepOptions = {},
): Promise<MatchSweepSummary> {
  const batchSize = options.batchSize ?? MATCH_BATCH_SIZE
  const now = options.now ?? Date.now
  const tmdb = createSweepTmdbCache(
    ctx.tmdb ?? createTmdbClient({ apiKey: ctx.config.tmdbApiKey }),
  )

  let matched = 0
  let skipped = 0
  let after: PageCursor | undefined

  while (!options.shouldStop?.()) {
    const page = await getMediaFilePage(ctx.db, {
      filter: 'unmatched',
      after,
      limit: batchSize,
    })
    if (page.length === 0) {
      break
    }

    for (const item of page) {
      if (options.shouldStop?.()) {
        return { matched, skipped, stoppedByCatalogError: false }
      }
      if (options.skipFileIds?.has(item.file.id)) {
        skipped += 1
        continue
      }

      const parsed = parseMediaFilename(item.file.filename, now)
      if (!parsed) {
        options.onFileUncertain?.(item.file.id)
        skipped += 1
        continue
      }

      try {
        const outcome = await tryMatchOneFile(ctx, tmdb, item.file.id, parsed)
        if (outcome === 'matched') {
          matched += 1
        } else {
          if (outcome === 'uncertain') {
            options.onFileUncertain?.(item.file.id)
          }
          skipped += 1
        }
      } catch (err) {
        if (err instanceof TmdbError) {
          if (err.reason !== 'not_configured') {
            options.onError?.(err)
          }
          // Stop the sweep immediately on TMDB outage, rate limit, or missing key so we retry later.
          return { matched, skipped, stoppedByCatalogError: true }
        }
        options.onError?.(err)
        skipped += 1
      }
    }

    if (page.length < batchSize) {
      break
    }
    const last = page[page.length - 1]!
    after = { createdAt: last.file.addedAt, id: last.file.id }
  }

  return { matched, skipped, stoppedByCatalogError: false }
}
