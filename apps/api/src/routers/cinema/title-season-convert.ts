// Conversions for GetTitleSeason: merging a stored season with TMDB's and turning each episode
// into the wire Episode with its state.
import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  TitleState,
  type EpisodeSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import type { CatalogEpisode } from '#/data/cinema/episode/types.js'
import type { TmdbEpisodeDetails, TmdbSeasonDetails } from '#/lib/tmdb/index.js'

import type { CatalogImageUrlSigner } from './catalog-images.js'
import { episodeToWire, type ArtUrlSigner } from './convert.js'
import { titleStateOf } from './title-page-convert.js'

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

/**
 * The season and episode number a request on this entry is filed under. A stored episode keeps
 * its stored numbers, as GetTitle uses, so a renumbered one never picks up another's request.
 */
export function seasonEntryJobKey(
  entry: SeasonEntry,
  seasonNumber: number,
): { seasonNumber: number; episodeNumber: number } {
  return 'stored' in entry
    ? {
        seasonNumber: entry.stored.seasonNumber,
        episodeNumber: entry.stored.episodeNumber,
      }
    : { seasonNumber, episodeNumber: entry.episodeNumber }
}

/** A season entry as a wire Episode with its state. A missing episode is Not in library or Requested. */
export function seasonEntryToWire(
  entry: SeasonEntry,
  seasonNumber: number,
  job: DownloadJobRow | undefined,
  artUrl: ArtUrlSigner,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof EpisodeSchema> {
  const numbers = { seasonNumber, episodeNumber: entry.episodeNumber }
  if ('stored' in entry) {
    return {
      ...episodeToWire(entry.stored, artUrl),
      ...numbers,
      state: titleStateOf(entry.stored.addedAt !== null, job),
    }
  }
  const ep = entry.missing
  const state = titleStateOf(false, job)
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
    // An episode the library never had is Not in library, not Evicted.
    state: state === TitleState.EVICTED ? TitleState.NOT_IN_LIBRARY : state,
  }
}
