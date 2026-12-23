import { ConnectError } from '@connectrpc/connect'
import {
  CatalogErrorReason,
  CatalogErrorSchema,
  CatalogKind,
  CinemaService,
  type MediaFile,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { useQuery } from '@lumavault/ui/rpc'
import { rpcErrorMessage } from '#/lib/format'

// Library titles matching a search are few, so one page is enough to find the TMDB id.
const LIBRARY_LOOKUP_PAGE_SIZE = 50

export type MatchTarget =
  | { case: 'movie'; tmdbId: number; title: string; releaseYear: number }
  | {
      case: 'episode'
      tmdbSeriesId: number
      seriesTitle: string
      seasonNumber: number
      episodeNumber: number
      episodeTitle: string
    }

export function episodeCode(season: number, episode: number): string {
  const pad = (value: number) => value.toString().padStart(2, '0')
  return `S${pad(season)}E${pad(episode)}`
}

export function targetLabel(target: MatchTarget): string {
  if (target.case === 'movie') {
    return target.releaseYear
      ? `${target.title} (${target.releaseYear})`
      : target.title
  }
  return `${target.seriesTitle} ${episodeCode(target.seasonNumber, target.episodeNumber)}`
}

/** The movie or episode a file is matched to, null for an unmatched file. */
export function matchedTitle(file: MediaFile): string | null {
  switch (file.match.case) {
    case 'movie':
      return targetLabel({ case: 'movie', ...file.match.value })
    case 'episode':
      return targetLabel({ case: 'episode', ...file.match.value })
    default:
      return null
  }
}

export function matchRequestTarget(target: MatchTarget) {
  if (target.case === 'movie') {
    return { case: 'tmdbMovieId' as const, value: target.tmdbId }
  }
  return {
    case: 'episode' as const,
    value: {
      tmdbSeriesId: target.tmdbSeriesId,
      seasonNumber: target.seasonNumber,
      episodeNumber: target.episodeNumber,
    },
  }
}

function isCurrentMatch(file: MediaFile, target: MatchTarget): boolean {
  const match = file.match
  if (target.case === 'movie') {
    return match.case === 'movie' && match.value.tmdbId === target.tmdbId
  }
  return (
    match.case === 'episode' &&
    match.value.tmdbSeriesId === target.tmdbSeriesId &&
    match.value.seasonNumber === target.seasonNumber &&
    match.value.episodeNumber === target.episodeNumber
  )
}

/**
 * The search to start from: the current match's title, or the filename without its extension,
 * separators, and anything from the year or episode code on.
 */
export function initialSearch(file: MediaFile): string {
  switch (file.match.case) {
    case 'movie':
      return file.match.value.title
    case 'episode':
      return file.match.value.seriesTitle
    default:
      return file.filename
        .replace(/\.[^.]+$/, '')
        .replace(/[._-]+/g, ' ')
        .replace(
          /\s(?:\(?(?:19|20)\d{2}\)?|s\d{1,2}e\d{1,3}|\d{1,2}x\d{1,3})\b.*$/i,
          '',
        )
        .trim()
  }
}

const CATALOG_ERROR_MESSAGES: Partial<Record<CatalogErrorReason, string>> = {
  [CatalogErrorReason.NOT_CONFIGURED]:
    'TMDB is not set up on this server. Set TMDB_API_KEY for the API and restart it to match files.',
  [CatalogErrorReason.RATE_LIMITED]:
    'TMDB is limiting requests right now. Try again in a minute.',
  [CatalogErrorReason.UNAVAILABLE]:
    'Could not reach TMDB. Try again in a moment.',
}

export function catalogErrorMessage(err: unknown, fallback: string): string {
  const reason =
    ConnectError.from(err).findDetails(CatalogErrorSchema)[0]?.reason
  return (
    (reason !== undefined ? CATALOG_ERROR_MESSAGES[reason] : undefined) ??
    rpcErrorMessage(err, fallback)
  )
}

/**
 * Whether another file already plays the picked movie or episode, so saving would replace it.
 * Browse lists only titles with a playable file, so finding the TMDB id there means it has one.
 */
export function useTargetHasOtherFile(
  file: MediaFile,
  target: MatchTarget | null,
): boolean {
  const movieTarget = target?.case === 'movie' ? target : null
  const episodeTarget = target?.case === 'episode' ? target : null

  const movies = useQuery(
    CinemaService.method.listTitles,
    {
      query: movieTarget?.title ?? '',
      kind: CatalogKind.MOVIE,
      pageSize: LIBRARY_LOOKUP_PAGE_SIZE,
    },
    { enabled: movieTarget !== null },
  )
  const seriesList = useQuery(
    CinemaService.method.listTitles,
    {
      query: episodeTarget?.seriesTitle ?? '',
      kind: CatalogKind.SERIES,
      pageSize: LIBRARY_LOOKUP_PAGE_SIZE,
    },
    { enabled: episodeTarget !== null },
  )
  const librarySeriesId =
    episodeTarget &&
    seriesList.data?.items.find(
      ({ item }) =>
        item.case === 'series' &&
        item.value.tmdbId === episodeTarget.tmdbSeriesId,
    )?.item.value?.id
  const series = useQuery(
    CinemaService.method.getSeries,
    { seriesId: librarySeriesId ?? '' },
    { enabled: Boolean(librarySeriesId) },
  )

  if (!target || isCurrentMatch(file, target)) {
    return false
  }
  if (target.case === 'movie') {
    return Boolean(
      movies.data?.items.some(
        ({ item }) =>
          item.case === 'movie' && item.value.tmdbId === target.tmdbId,
      ),
    )
  }
  return Boolean(
    series.data?.series?.seasons
      .find((season) => season.seasonNumber === target.seasonNumber)
      ?.episodes.some(
        (episode) => episode.episodeNumber === target.episodeNumber,
      ),
  )
}
