// Conversions and shared helpers between CinemaService wire types and the API's own values.
// Shared by the Cinema router files; it registers no RPCs itself.
import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { LumaVaultClient } from '@lumavault/sdk'
import {
  CatalogErrorReason,
  CatalogErrorSchema,
  CatalogKind,
  MediaContainer,
  MediaFileFilter,
  MediaFileKind,
  NoPlayableSourceErrorSchema,
  PlayableRefSchema,
  UnsupportedMediaFormatErrorSchema,
  type AudioTrackSchema,
  type CatalogItemSchema,
  type CatalogSearchResultSchema,
  type ContinueWatchingItemSchema,
  type EpisodeSchema,
  type GetCatalogSeasonResponseSchema,
  type GetCatalogSeriesResponseSchema,
  type GetDownloadResponseSchema,
  type MatchMediaFileRequest,
  type MediaFileSchema,
  type MovieSchema,
  type PlayableRef,
  type PlaybackCapabilities,
  type PlaybackSourceSchema,
  type SeasonSchema,
  type SeriesSchema,
  type SeriesSummarySchema,
  type SubtitleTrackSchema,
  type WatchProgressSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { signReadTicket } from '#/auth/tickets.js'
import type { AudioTrackRow } from '#/data/cinema/audio/types.js'
import type {
  CatalogEpisode,
  ContinueWatchingEpisodeRow,
} from '#/data/cinema/episode/types.js'
import type {
  MediaContainerValue,
  MediaFileDetails,
  MediaFileFilterMode,
  MediaFileKindValue,
  MediaFileRow,
  PlayableOriginalFile,
} from '#/data/cinema/media-file/types.js'
import type {
  CatalogMovie,
  ContinueWatchingMovie,
  PlayableMovie,
} from '#/data/cinema/movie/types.js'
import type {
  CatalogSeriesSummary,
  PlayableSeriesSummary,
} from '#/data/cinema/series/types.js'
import type { SubtitleTrackRow } from '#/data/cinema/subtitle/types.js'
import type {
  WatchProgressRow,
  WatchProgressTarget,
} from '#/data/cinema/watch-progress/types.js'
import type { PageCursor } from '#/data/sql.js'
import { requireApp } from '#/guards.js'
import { log } from '#/lib/logger.js'
import {
  TmdbError,
  type TmdbErrorReason,
  type TmdbMediaKind,
  type TmdbSearchResult,
  type TmdbSeasonDetails,
  type TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'
import {
  nonNegativeIntSchema,
  parseInput,
  positiveIntSchema,
  requiredUuidSchema,
  uuidSchema,
} from '#/lib/validation.js'
import type { ModuleContext } from '#/server/modules.js'
import { releaseObject } from '#/services/quotas/index.js'
import { z } from 'zod'

import type { CatalogImageUrlSigner } from './catalog-images.js'
import {
  FINISH_THRESHOLD_PERCENT,
  HLS_MIME_TYPE,
  PERCENT_SCALE,
} from './constants.js'

export type ArtUrlSigner = (objectId: string | null) => string

export interface SignedMediaUrl {
  url: string
  expiresAt: Date
}

export type MediaUrlSigner = (
  objectId: string,
  options?: { download?: boolean },
) => SignedMediaUrl

const MEDIA_FILE_KIND_TO_WIRE: Record<MediaFileKindValue, MediaFileKind> = {
  original: MediaFileKind.ORIGINAL,
}

const MEDIA_CONTAINER_TO_WIRE: Record<MediaContainerValue, MediaContainer> = {
  mp4: MediaContainer.MP4,
  mov: MediaContainer.MOV,
}

const MEDIA_CONTAINER_TO_MIME: Record<MediaContainerValue, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
}

const playableTargetSchema = z.discriminatedUnion(
  'case',
  [
    z.object({
      case: z.literal('movieId'),
      value: requiredUuidSchema('movie_id'),
    }),
    z.object({
      case: z.literal('episodeId'),
      value: requiredUuidSchema('episode_id'),
    }),
  ],
  { error: 'target movie_id or episode_id is required' },
)

/** Signs an active object ID into a short-lived Gateway stream or download URL. */
export function createMediaUrlSigner(
  ctx: Pick<ModuleContext, 'config'>,
): MediaUrlSigner {
  const sdk = new LumaVaultClient({ baseUrl: ctx.config.gatewayUrl })
  return (objectId, options) => {
    const { ticket, expiresAt } = signReadTicket(ctx.config.ticketSecret, {
      objectId,
    })
    return {
      url: sdk.streamUrl(objectId, {
        ticket,
        download: options?.download,
      }),
      expiresAt,
    }
  }
}

/** Signs an active art object ID into a short-lived Gateway stream URL, or returns empty. */
export function createArtUrlSigner(
  ctx: Pick<ModuleContext, 'config'>,
): ArtUrlSigner {
  const sign = createMediaUrlSigner(ctx)
  return (objectId) => (objectId ? sign(objectId).url : '')
}

/** Verifies the caller is signed in with Cinema access (or is a Super-Admin). */
export function requireCinemaAccess(
  call: Parameters<typeof requireApp>[0],
  ctx: ModuleContext,
) {
  return requireApp(call, ctx, 'cinema', {
    allowSuperAdminWithoutHousehold: true,
  })
}

/** Validates that a decoded page cursor carries a UUID ID. */
export function assertUuidCursor(after: PageCursor | undefined): void {
  if (after) {
    parseInput(uuidSchema, after.id, 'page_token is not valid')
  }
}

export function mediaFileKindToWire(kind: MediaFileKindValue): MediaFileKind {
  return MEDIA_FILE_KIND_TO_WIRE[kind]
}

export function mediaContainerToWire(
  container: MediaContainerValue,
): MediaContainer {
  return MEDIA_CONTAINER_TO_WIRE[container]
}

export function mediaContainerToMimeType(
  container: MediaContainerValue,
): string {
  return MEDIA_CONTAINER_TO_MIME[container]
}

/** The list filter named by a request, defaulting UNSPECIFIED to all files. */
export function mediaFileFilterFromWire(
  filter: MediaFileFilter,
): MediaFileFilterMode {
  switch (filter) {
    case MediaFileFilter.UNSPECIFIED:
    case MediaFileFilter.ALL:
      return 'all'
    case MediaFileFilter.UNMATCHED:
      return 'unmatched'
    case MediaFileFilter.MATCHED:
      return 'matched'
    case MediaFileFilter.MOVIES:
      return 'movies'
    default:
      throw new ConnectError('filter is not valid', Code.InvalidArgument)
  }
}

/** InvalidArgument error carrying UnsupportedMediaFormatError details for rejected uploads. */
export function unsupportedMediaFormatError(
  detectedFormat: string,
): ConnectError {
  return new ConnectError(
    'unsupported media format; only MP4 and MOV are supported',
    Code.InvalidArgument,
    undefined,
    [
      {
        desc: UnsupportedMediaFormatErrorSchema,
        value: create(UnsupportedMediaFormatErrorSchema, {
          detectedFormat,
          supportedContainers: [MediaContainer.MP4, MediaContainer.MOV],
        }),
      },
    ],
  )
}

/** A library media file with its size and optional movie or episode match as a wire MediaFile. */
export function mediaFileToWire(
  details: MediaFileDetails,
  artUrl?: ArtUrlSigner,
): MessageInitShape<typeof MediaFileSchema> {
  const { file, sizeBytes, movie, moviePosterObjectId, episode, series } =
    details
  return {
    id: file.id,
    objectId: file.objectId,
    filename: file.filename,
    sizeBytes,
    kind: mediaFileKindToWire(file.kind),
    container: mediaContainerToWire(file.container),
    match: movie
      ? {
          case: 'movie',
          value: {
            movieId: movie.id,
            tmdbId: movie.tmdbId,
            title: movie.title,
            releaseYear: movie.releaseYear ?? 0,
            posterUrl: artUrl ? artUrl(moviePosterObjectId) : '',
          },
        }
      : episode && series
        ? {
            case: 'episode',
            value: {
              seriesId: episode.seriesId,
              episodeId: episode.id,
              tmdbSeriesId: series.tmdbId,
              seriesTitle: series.title,
              seasonNumber: episode.seasonNumber,
              episodeNumber: episode.episodeNumber,
              episodeTitle: episode.title,
            },
          }
        : { case: undefined },
    addedAt: timestampFromDate(file.addedAt),
  }
}

/** Validates a PlayableRef from a request and converts it into a WatchProgressTarget. */
export function playableRefFromWire(
  ref: PlayableRef | undefined,
): WatchProgressTarget {
  const target = parseInput(playableTargetSchema, ref?.target)
  return target.case === 'movieId'
    ? { kind: 'movie', id: target.value }
    : { kind: 'episode', id: target.value }
}

/** Converts a normalized movie or episode target back into a wire PlayableRef. */
export function playableRefToWire(target: WatchProgressTarget): PlayableRef {
  return create(PlayableRefSchema, {
    target:
      target.kind === 'movie'
        ? { case: 'movieId', value: target.id }
        : { case: 'episodeId', value: target.id },
  })
}

/** True when playback has reached the completion threshold for a known duration. */
export function hasReachedFinish(
  positionMs: bigint,
  durationMs: bigint,
): boolean {
  return (
    durationMs > 0n &&
    positionMs * PERCENT_SCALE >= durationMs * FINISH_THRESHOLD_PERCENT
  )
}

/** Saved resume position in milliseconds, or zero when starting fresh or already finished. */
export function resumePositionFromProgress(
  progress: WatchProgressRow | null,
): bigint {
  return progress && !progress.finished ? progress.positionMs : 0n
}

/** NotFound error naming the missing movie or episode. */
export function targetNotFoundError(target: WatchProgressTarget): ConnectError {
  return new ConnectError(
    target.kind === 'movie' ? 'movie not found' : 'episode not found',
    Code.NotFound,
  )
}

/** FailedPrecondition error carrying NoPlayableSourceError details when a title has no file. */
export function noPlayableSourceError(
  target: WatchProgressTarget,
): ConnectError {
  return new ConnectError(
    target.kind === 'movie'
      ? 'movie has no playable source'
      : 'episode has no playable source',
    Code.FailedPrecondition,
    undefined,
    [
      {
        desc: NoPlayableSourceErrorSchema,
        value: create(NoPlayableSourceErrorSchema, {
          target: playableRefToWire(target),
        }),
      },
    ],
  )
}

/** NotFound error when an existing movie or episode has no downloadable original file. */
export function noDownloadableFileError(
  target: WatchProgressTarget,
): ConnectError {
  return new ConnectError(
    target.kind === 'movie'
      ? 'movie has no downloadable file'
      : 'episode has no downloadable file',
    Code.NotFound,
  )
}

/** An original media file and its signed stream URL as a CinemaService PlaybackSource. */
export function playbackSourceToWire(
  file: MediaFileRow,
  signed: SignedMediaUrl,
): MessageInitShape<typeof PlaybackSourceSchema> {
  return {
    url: signed.url,
    mimeType: mediaContainerToMimeType(file.container),
    expiresAt: timestampFromDate(signed.expiresAt),
  }
}

/** A subtitle track row and its signed stream URL as a CinemaService SubtitleTrack. */
export function subtitleTrackToWire(
  track: SubtitleTrackRow,
  signed: SignedMediaUrl,
): MessageInitShape<typeof SubtitleTrackSchema> {
  return {
    id: track.id,
    language: track.language ?? '',
    label: track.label,
    isDefault: track.isDefault,
    isForced: track.isForced,
    url: signed.url,
    expiresAt: timestampFromDate(signed.expiresAt),
    addedAt: timestampFromDate(track.addedAt),
  }
}

/** A signed HLS master playlist URL as a CinemaService PlaybackSource. */
export function hlsPlaybackSourceToWire(
  signed: SignedMediaUrl,
): MessageInitShape<typeof PlaybackSourceSchema> {
  return {
    url: signed.url,
    mimeType: HLS_MIME_TYPE,
    expiresAt: timestampFromDate(signed.expiresAt),
  }
}

/** True when the client capabilities declare support for HLS playback. */
export function supportsHlsContainer(
  capabilities: PlaybackCapabilities | undefined,
): boolean {
  return (
    capabilities?.containers.some(
      (container) => container.toLowerCase() === 'hls',
    ) ?? false
  )
}

/** An audio track row as a CinemaService AudioTrack message. */
export function audioTrackToWire(
  track: AudioTrackRow,
): MessageInitShape<typeof AudioTrackSchema> {
  return {
    id: track.id,
    streamIndex: track.streamIndex,
    language: track.language ?? '',
    label: track.label,
    codec: track.codec,
    channels: track.channels,
    isDefault: track.isDefault,
  }
}

/** An original media file and its signed download URL as a CinemaService GetDownloadResponse. */
export function downloadToWire(
  source: PlayableOriginalFile,
  signed: SignedMediaUrl,
): MessageInitShape<typeof GetDownloadResponseSchema> {
  return {
    url: signed.url,
    filename: source.file.filename,
    sizeBytes: source.sizeBytes,
    expiresAt: timestampFromDate(signed.expiresAt),
  }
}

/** A watch progress row as a CinemaService WatchProgress message. */
export function progressToWire(
  row: WatchProgressRow,
): MessageInitShape<typeof WatchProgressSchema> {
  return {
    positionMs: row.positionMs,
    durationMs: row.durationMs,
    finished: row.finished,
    watchCount: row.watchCount,
    updatedAt: timestampFromDate(row.updatedAt),
  }
}

/** A movie row as a CinemaService Movie message, not available with added_at unset when it has no file. */
export function movieToWire(
  movie: CatalogMovie,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof MovieSchema> {
  return {
    id: movie.id,
    tmdbId: movie.tmdbId,
    title: movie.title,
    overview: movie.overview,
    releaseYear: movie.releaseYear ?? 0,
    runtimeMinutes: movie.runtimeMinutes ?? 0,
    posterUrl: artUrl(movie.posterObjectId),
    backdropUrl: artUrl(movie.backdropObjectId),
    progress: movie.progress ? progressToWire(movie.progress) : undefined,
    addedAt: movie.addedAt ? timestampFromDate(movie.addedAt) : undefined,
    available: movie.addedAt !== null,
  }
}

function seriesBaseFields(series: CatalogSeriesSummary, artUrl: ArtUrlSigner) {
  return {
    id: series.id,
    tmdbId: series.tmdbId,
    title: series.title,
    overview: series.overview,
    firstAirYear: series.firstAirYear ?? 0,
    posterUrl: artUrl(series.posterObjectId),
    backdropUrl: artUrl(series.backdropObjectId),
    watchedEpisodeCount: series.watchedEpisodeCount,
    totalEpisodeCount: series.totalEpisodeCount,
    totalSizeBytes: series.totalSizeBytes,
    addedAt: series.addedAt ? timestampFromDate(series.addedAt) : undefined,
  }
}

/** A playable series summary as a CinemaService SeriesSummary message. */
export function seriesSummaryToWire(
  series: PlayableSeriesSummary,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof SeriesSummarySchema> {
  return {
    ...seriesBaseFields(series, artUrl),
    totalSizeBytes: series.totalSizeBytes,
  }
}

/** An episode row as a CinemaService Episode message, not available with added_at unset when it has no file. */
export function episodeToWire(
  episode: CatalogEpisode,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof EpisodeSchema> {
  return {
    id: episode.id,
    tmdbId: episode.tmdbId,
    seasonNumber: episode.seasonNumber,
    episodeNumber: episode.episodeNumber,
    title: episode.title,
    overview: episode.overview,
    runtimeMinutes: episode.runtimeMinutes ?? 0,
    stillUrl: artUrl(episode.stillObjectId),
    airDate: episode.airDate ?? '',
    progress: episode.progress ? progressToWire(episode.progress) : undefined,
    addedAt: episode.addedAt ? timestampFromDate(episode.addedAt) : undefined,
    available: episode.addedAt !== null,
  }
}

function groupSeasons(
  episodes: CatalogEpisode[],
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof SeasonSchema>[] {
  const seasons: {
    seasonNumber: number
    episodes: MessageInitShape<typeof EpisodeSchema>[]
  }[] = []
  for (const ep of episodes) {
    const last = seasons[seasons.length - 1]
    if (last && last.seasonNumber === ep.seasonNumber) {
      last.episodes.push(episodeToWire(ep, artUrl))
    } else {
      seasons.push({
        seasonNumber: ep.seasonNumber,
        episodes: [episodeToWire(ep, artUrl)],
      })
    }
  }
  return seasons
}

/** A series with its episodes, file or not, grouped into ascending seasons. */
export function seriesToWire(
  series: CatalogSeriesSummary,
  episodes: CatalogEpisode[],
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof SeriesSchema> {
  return {
    ...seriesBaseFields(series, artUrl),
    seasons: groupSeasons(episodes, artUrl),
  }
}

/** A movie or series summary wrapped as a CinemaService CatalogItem. */
export function catalogItemToWire(
  entry:
    | { kind: 'movie'; movie: PlayableMovie }
    | { kind: 'series'; series: PlayableSeriesSummary },
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof CatalogItemSchema> {
  if (entry.kind === 'movie') {
    return {
      item: { case: 'movie', value: movieToWire(entry.movie, artUrl) },
    }
  }
  return {
    item: { case: 'series', value: seriesSummaryToWire(entry.series, artUrl) },
  }
}

/** An in-progress movie or episode entry, file or not, wrapped as a CinemaService ContinueWatchingItem. */
export function continueWatchingItemToWire(
  entry:
    | { kind: 'movie'; item: ContinueWatchingMovie }
    | { kind: 'episode'; item: ContinueWatchingEpisodeRow },
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof ContinueWatchingItemSchema> {
  if (entry.kind === 'movie') {
    return {
      item: { case: 'movie', value: movieToWire(entry.item.movie, artUrl) },
      progress: progressToWire(entry.item.progress),
    }
  }
  return {
    item: {
      case: 'episode',
      value: {
        seriesId: entry.item.seriesId,
        seriesTitle: entry.item.seriesTitle,
        seriesPosterUrl: artUrl(entry.item.seriesPosterObjectId),
        seriesBackdropUrl: artUrl(entry.item.seriesBackdropObjectId),
        episode: episodeToWire(entry.item.episode, artUrl),
      },
    },
    progress: entry.item.progress
      ? progressToWire(entry.item.progress)
      : undefined,
  }
}

/** Validated catalog match target parsed from a MatchMediaFileRequest. */
export type CatalogMatchTarget =
  | { kind: 'movie'; tmdbMovieId: number }
  | {
      kind: 'episode'
      tmdbSeriesId: number
      seasonNumber: number
      episodeNumber: number
    }

const matchTargetSchema = z.discriminatedUnion(
  'case',
  [
    z.object({
      case: z.literal('tmdbMovieId'),
      value: positiveIntSchema('tmdb_movie_id'),
    }),
    z.object({
      case: z.literal('episode'),
      value: z.object({
        tmdbSeriesId: positiveIntSchema('tmdb_series_id'),
        seasonNumber: nonNegativeIntSchema('season_number'),
        episodeNumber: positiveIntSchema('episode_number'),
      }),
    }),
  ],
  { error: 'target tmdb_movie_id or episode is required' },
)

const CATALOG_KIND_TO_WIRE: Record<TmdbMediaKind, CatalogKind> = {
  movie: CatalogKind.MOVIE,
  series: CatalogKind.SERIES,
}

const CATALOG_ERROR_MAP: Record<
  TmdbErrorReason,
  { code: Code; reason: CatalogErrorReason; message: string }
> = {
  not_configured: {
    code: Code.FailedPrecondition,
    reason: CatalogErrorReason.NOT_CONFIGURED,
    message: 'metadata catalog is not configured',
  },
  rate_limited: {
    code: Code.ResourceExhausted,
    reason: CatalogErrorReason.RATE_LIMITED,
    message: 'metadata catalog rate limit exceeded',
  },
  unavailable: {
    code: Code.Unavailable,
    reason: CatalogErrorReason.UNAVAILABLE,
    message: 'metadata catalog is unavailable',
  },
}

/** Converts a wire CatalogKind filter to a TMDB kind, or undefined to search both. */
export function catalogKindFromWire(
  kind: CatalogKind,
): TmdbMediaKind | undefined {
  switch (kind) {
    case CatalogKind.UNSPECIFIED:
      return undefined
    case CatalogKind.MOVIE:
      return 'movie'
    case CatalogKind.SERIES:
      return 'series'
    default:
      throw new ConnectError('kind is not valid', Code.InvalidArgument)
  }
}

export function catalogKindToWire(kind: TmdbMediaKind): CatalogKind {
  return CATALOG_KIND_TO_WIRE[kind]
}

/**
 * A TMDB search hit as a CatalogSearchResult, with its library ID when the title is playable in
 * the library and image links that point at the API image proxy.
 */
export function catalogSearchResultToWire(
  result: TmdbSearchResult,
  libraryId: string | undefined,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof CatalogSearchResultSchema> {
  return {
    tmdbId: result.tmdbId,
    kind: catalogKindToWire(result.kind),
    title: result.title,
    overview: result.overview,
    releaseYear: result.releaseYear ?? 0,
    inLibrary: libraryId !== undefined,
    libraryId: libraryId ?? '',
    posterUrl: imageUrl('poster', result.posterPath),
    backdropUrl: imageUrl('backdrop', result.backdropPath),
  }
}

/** TMDB series metadata and season summaries as a GetCatalogSeriesResponse wire message. */
export function catalogSeriesToWire(
  series: TmdbSeriesDetails,
): MessageInitShape<typeof GetCatalogSeriesResponseSchema> {
  const seasons = [...series.seasons]
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
    .map((season) => ({
      seasonNumber: season.seasonNumber,
      name: season.name,
      episodeCount: season.episodeCount,
      airDate: season.airDate ?? '',
    }))
  return {
    tmdbSeriesId: series.tmdbId,
    title: series.title,
    firstAirYear: series.firstAirYear ?? 0,
    seasons,
  }
}

/** TMDB season episode summaries as a GetCatalogSeasonResponse wire message, with still links that point at the API image proxy. */
export function catalogSeasonToWire(
  season: TmdbSeasonDetails,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof GetCatalogSeasonResponseSchema> {
  const episodes = [...season.episodes]
    .sort((a, b) => a.episodeNumber - b.episodeNumber)
    .map((ep) => ({
      episodeNumber: ep.episodeNumber,
      title: ep.title,
      overview: ep.overview,
      airDate: ep.airDate ?? '',
      stillUrl: imageUrl('still', ep.stillPath),
      runtimeMinutes: ep.runtimeMinutes ?? 0,
    }))
  return {
    tmdbSeriesId: season.tmdbSeriesId,
    seasonNumber: season.seasonNumber,
    episodes,
  }
}

/** Validates a MatchMediaFileRequest target oneof into a typed movie or episode target. */
export function matchTargetFromWire(
  target: MatchMediaFileRequest['target'],
): CatalogMatchTarget {
  const parsed = parseInput(matchTargetSchema, target)
  if (parsed.case === 'tmdbMovieId') {
    return { kind: 'movie', tmdbMovieId: parsed.value }
  }
  return {
    kind: 'episode',
    tmdbSeriesId: parsed.value.tmdbSeriesId,
    seasonNumber: parsed.value.seasonNumber,
    episodeNumber: parsed.value.episodeNumber,
  }
}

/** ConnectError carrying a typed CatalogError detail for TMDB lookup failures. */
export function catalogErrorFromTmdb(err: TmdbError): ConnectError {
  const mapped = CATALOG_ERROR_MAP[err.reason]
  return new ConnectError(mapped.message, mapped.code, undefined, [
    {
      desc: CatalogErrorSchema,
      value: create(CatalogErrorSchema, { reason: mapped.reason }),
    },
  ])
}

/**
 * Releases every object ID in order without letting one Gateway error leak the rest. A failure
 * is logged with logFields, such as the media file, plus the request's user and household.
 */
export async function releaseObjectsBestEffort(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  objectIds: readonly string[],
  logFields: Record<string, unknown> = {},
): Promise<void> {
  for (const objectId of objectIds) {
    try {
      await releaseObject(ctx, objectId)
    } catch (err) {
      log().error(
        { ...logFields, err, object_id: objectId },
        'failed to release cinema object',
      )
    }
  }
}

/** Runs a TMDB call and converts any TmdbError into a ConnectError with CatalogError details. */
export async function withCatalogErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof TmdbError) {
      throw catalogErrorFromTmdb(err)
    }
    throw err
  }
}
