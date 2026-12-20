// Serves GetTitleSeason: one season of a series page, stored episodes from the library and missing
// ones from TMDB, so a page loads TMDB only for the season it opens.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CinemaService,
  TitleState,
  type EpisodeSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { getLibraryEpisodesBySeriesId } from '#/data/cinema/episode/get-episode.js'
import type { CatalogEpisode } from '#/data/cinema/episode/types.js'
import { getMyLatestRequestedJobs } from '#/data/cinema/request/get-request.js'
import { getLibrarySeriesByTmdbId } from '#/data/cinema/series/get-series-page.js'
import type { TmdbEpisodeDetails, TmdbSeasonDetails } from '#/lib/tmdb/index.js'
import {
  nonNegativeIntSchema,
  parseInput,
  positiveIntSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import { fetchSeason } from '#/services/cinema-titles/index.js'

import {
  createCatalogImageUrlSigner,
  type CatalogImageUrlSigner,
} from './catalog-images.js'
import {
  createArtUrlSigner,
  episodeToWire,
  requireCinemaAccess,
  type ArtUrlSigner,
} from './convert.js'
import { titleStateOf } from './title-page-convert.js'

const tmdbSeriesIdSchema = positiveIntSchema('tmdb_series_id')
const seasonNumberSchema = nonNegativeIntSchema('season_number')

/** One episode of a season: stored in the library, or only on TMDB. Numbers are as shown. */
export type SeasonEntry = { episodeNumber: number } & (
  { stored: CatalogEpisode } | { missing: TmdbEpisodeDetails }
)

/**
 * Lists a season once per episode. A TMDB episode matches a stored one by TMDB ID first, then by
 * number within the season, and a match shows at TMDB's number. Stored episodes TMDB does not
 * list keep their stored number. Without a TMDB season only stored episodes list.
 */
export function mergeSeason(
  stored: CatalogEpisode[],
  seasonNumber: number,
  tmdb: TmdbSeasonDetails | null | undefined,
): SeasonEntry[] {
  const inSeason = stored.filter((ep) => ep.seasonNumber === seasonNumber)
  const entries: SeasonEntry[] = []
  const used = new Set<string>()
  if (tmdb) {
    const byTmdbId = new Map(stored.map((ep) => [ep.tmdbId, ep]))
    const listed = new Set(tmdb.episodes.map((ep) => ep.tmdbId))
    // A number only matches a stored episode whose own TMDB ID this season does not list, so a
    // renumbered episode cannot also take the slot of the one now at its old number.
    const byNumber = new Map(
      inSeason
        .filter((ep) => !listed.has(ep.tmdbId))
        .map((ep) => [ep.episodeNumber, ep]),
    )
    for (const ep of tmdb.episodes) {
      const match = byTmdbId.get(ep.tmdbId) ?? byNumber.get(ep.episodeNumber)
      if (match && !used.has(match.id)) {
        used.add(match.id)
        entries.push({ episodeNumber: ep.episodeNumber, stored: match })
      } else {
        entries.push({ episodeNumber: ep.episodeNumber, missing: ep })
      }
    }
  }
  for (const ep of inSeason) {
    if (!used.has(ep.id)) {
      entries.push({ episodeNumber: ep.episodeNumber, stored: ep })
    }
  }
  return entries.sort((a, b) => a.episodeNumber - b.episodeNumber)
}

function seasonEntryToWire(
  entry: SeasonEntry,
  seasonNumber: number,
  state: TitleState,
  artUrl: ArtUrlSigner,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof EpisodeSchema> {
  const numbers = { seasonNumber, episodeNumber: entry.episodeNumber }
  if ('stored' in entry) {
    return { ...episodeToWire(entry.stored, artUrl), ...numbers, state }
  }
  const ep = entry.missing
  return {
    id: '',
    tmdbId: ep.tmdbId,
    ...numbers,
    title: ep.title,
    overview: ep.overview,
    runtimeMinutes: ep.runtimeMinutes ?? 0,
    stillUrl: imageUrl('still', ep.stillPath),
    airDate: ep.airDate ?? '',
    available: false,
    state,
  }
}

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
      const jobs = await getMyLatestRequestedJobs(
        ctx.db,
        viewer.userId,
        entries
          .filter((e) => !('stored' in e) || e.stored.addedAt === null)
          .map((e) => ({
            kind: 'episode' as const,
            tmdbSeriesId,
            seasonNumber,
            episodeNumber: e.episodeNumber,
          })),
      )
      const jobByEpisode = new Map(
        jobs
          .filter((job) => job.seasonNumber === seasonNumber)
          .map((job) => [job.episodeNumber, job]),
      )
      const episodes = entries.map((entry) => {
        const isStored = 'stored' in entry
        const state = titleStateOf(
          isStored && entry.stored.addedAt !== null,
          jobByEpisode.get(entry.episodeNumber),
        )
        // An episode the library never had is Not in library, not Evicted.
        return seasonEntryToWire(
          entry,
          seasonNumber,
          state === TitleState.EVICTED && !isStored
            ? TitleState.NOT_IN_LIBRARY
            : state,
          artUrl,
          imageUrl,
        )
      })
      return { seasonNumber, episodes, checked: tmdb !== undefined }
    })
  },
}
