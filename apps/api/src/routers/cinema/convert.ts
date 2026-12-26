// Conversions and shared helpers between CinemaService wire types and the API's own values.
// Shared by the Cinema router files; it registers no RPCs itself.
import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { LumaVaultClient } from '@lumavault/sdk'
import {
  BackfillState,
  CatalogErrorReason,
  CatalogErrorSchema,
  CatalogKind,
  MediaContainer,
  MediaFileFilter,
  MediaFileKind,
  NoPlayableSourceErrorSchema,
  NoPlayableSourceReason,
  PlayableRefSchema,
  QualityTier,
  UnsupportedMediaFormatErrorSchema,
  type AudioTrackSchema,
  type CatalogSearchResultSchema,
  type CatalogSeasonSummarySchema,
  type EpisodeSchema,
  type GenreSchema,
  type GetCatalogSeasonResponseSchema,
  type GetCatalogSeriesResponseSchema,
  type MatchMediaFileRequest,
  type MediaFileSchema,
  type MovieSchema,
  type PlayableRef,
  type PlaybackCapabilities,
  type PlaybackSourceSchema,
  type SeriesSummarySchema,
  type SubtitleTrackSchema,
  type WatchProgressSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { signReadTicket } from '#/auth/tickets.js'
import type { AudioTrackRow } from '#/data/cinema/audio/types.js'
import type { CatalogEpisode } from '#/data/cinema/episode/types.js'
import type {
  BackfillStateValue,
  MediaContainerValue,
  MediaFileDetails,
  MediaFileFilterMode,
  MediaFileKindValue,
} from '#/data/cinema/media-file/types.js'
import type { CatalogMovie } from '#/data/cinema/movie/types.js'
import type { CatalogSeriesSummary } from '#/data/cinema/series/types.js'
import type { SubtitleTrackRow } from '#/data/cinema/subtitle/types.js'
import type {
  WatchProgressRow,
  WatchProgressTarget,
} from '#/data/cinema/watch-progress/types.js'
import { requireApp } from '#/guards.js'
import { log } from '#/lib/logger.js'
import {
  TmdbError,
  type TmdbErrorReason,
  type TmdbMediaKind,
  type TmdbSearchResult,
  type TmdbSeasonDetails,
  type TmdbSeasonSummary,
  type TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'
import {
  nonNegativeIntSchema,
  parseInput,
  positiveIntSchema,
  requiredUuidSchema,
} from '#/lib/validation.js'
import type { ModuleContext } from '#/server/modules.js'
import type { QualityTier as QualityTierValue } from '#/services/cinema-library/index.js'
import { releaseObject } from '#/services/quotas/index.js'
import { z } from 'zod'

import type { CatalogImageUrlSigner } from './catalog-images.js'
import {
  ART_URL_WINDOW_MS,
  FINISH_THRESHOLD_PERCENT,
  HLS_MIME_TYPE,
  PERCENT_SCALE,
  SURROUND_AUDIO_CODECS,
} from './constants.js'
import type { PlayerProfile, QualityCap } from './hls-ladder.js'

export type ArtUrlSigner = (objectId: string | null) => string

export interface SignedMediaUrl {
  url: string
  expiresAt: Date
}

export type MediaUrlSigner = (objectId: string) => SignedMediaUrl

const MEDIA_FILE_KIND_TO_WIRE: Record<MediaFileKindValue, MediaFileKind> = {
  original: MediaFileKind.ORIGINAL,
}

const MEDIA_CONTAINER_TO_WIRE: Record<MediaContainerValue, MediaContainer> = {
  mp4: MediaContainer.MP4,
  mov: MediaContainer.MOV,
}

// PlaybackCapabilities video codec name for each fMP4 video sample entry. Dolby Vision entries
// count as HEVC, which they carry.
const SAMPLE_ENTRY_TO_VIDEO_CODEC: Partial<
  Record<string, 'h264' | 'hevc' | 'av1'>
> = {
  avc1: 'h264',
  avc3: 'h264',
  hvc1: 'hevc',
  hev1: 'hevc',
  dvh1: 'hevc',
  dvhe: 'hevc',
  av01: 'av1',
}

const QUALITY_TIER_TO_WIRE: Record<QualityTierValue, QualityTier> = {
  '4k': QualityTier.QUALITY_TIER_4K,
  '1080p': QualityTier.QUALITY_TIER_1080P,
  '720p': QualityTier.QUALITY_TIER_720P,
  '480p': QualityTier.QUALITY_TIER_480P,
}

const QUALITY_TIER_FROM_WIRE: Partial<Record<QualityTier, QualityTierValue>> = {
  [QualityTier.QUALITY_TIER_4K]: '4k',
  [QualityTier.QUALITY_TIER_1080P]: '1080p',
  [QualityTier.QUALITY_TIER_720P]: '720p',
  [QualityTier.QUALITY_TIER_480P]: '480p',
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

/** Signs an active object ID into a short-lived Gateway stream URL. */
export function createMediaUrlSigner(
  ctx: Pick<ModuleContext, 'config'>,
  now: () => Date = () => new Date(),
): MediaUrlSigner {
  const sdk = new LumaVaultClient({ baseUrl: ctx.config.gatewayUrl })
  return (objectId) => {
    const { ticket, expiresAt } = signReadTicket(
      ctx.config.ticketSecret,
      { objectId },
      now(),
    )
    return {
      url: sdk.streamUrl(objectId, { ticket }),
      expiresAt,
    }
  }
}

/** Signs an active art object ID into a short-lived Gateway stream URL, or returns empty. */
export function createArtUrlSigner(
  ctx: Pick<ModuleContext, 'config'>,
  now: () => number = Date.now,
): ArtUrlSigner {
  // Signing from the start of the current window keeps each image's URL the same across
  // requests, so browsers reuse their cached copy instead of downloading it again.
  const sign = createMediaUrlSigner(
    ctx,
    () => new Date(Math.floor(now() / ART_URL_WINDOW_MS) * ART_URL_WINDOW_MS),
  )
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

export function mediaFileKindToWire(kind: MediaFileKindValue): MediaFileKind {
  return MEDIA_FILE_KIND_TO_WIRE[kind]
}

const BACKFILL_STATE_TO_WIRE: Record<BackfillStateValue, BackfillState> = {
  queued: BackfillState.QUEUED,
  failed: BackfillState.FAILED,
  done: BackfillState.DONE,
}

export function backfillStateToWire(
  state: BackfillStateValue | null,
): BackfillState {
  return state ? BACKFILL_STATE_TO_WIRE[state] : BackfillState.UNSPECIFIED
}

export function mediaContainerToWire(
  container: MediaContainerValue,
): MediaContainer {
  return MEDIA_CONTAINER_TO_WIRE[container]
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
    objectId: file.objectId ?? '',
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
    // A file that failed only for its copies is current and plays, so it is not shown as failed.
    backfillState:
      file.backfillState === 'failed' &&
      file.backfillReason === 'missing_copies'
        ? BackfillState.UNSPECIFIED
        : backfillStateToWire(file.backfillState),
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

/** FailedPrecondition error carrying NoPlayableSourceError details, with why nothing plays. */
export function noPlayableSourceError(
  target: WatchProgressTarget,
  reason: NoPlayableSourceReason,
  message = `${target.kind} has no playable source`,
): ConnectError {
  return new ConnectError(message, Code.FailedPrecondition, undefined, [
    {
      desc: NoPlayableSourceErrorSchema,
      value: create(NoPlayableSourceErrorSchema, {
        target: playableRefToWire(target),
        reason,
      }),
    },
  ])
}

/** Why a stored file cannot play over HLS, or null when it can. */
export function missingHlsReason(
  hasVideoVariant: boolean,
  audioTracks: readonly { objectId: string | null }[],
): NoPlayableSourceReason | null {
  // A variant holds video only, so HLS also needs an audio track stored on its own.
  if (hasVideoVariant && audioTracks.length === 0) {
    return NoPlayableSourceReason.NO_AUDIO
  }
  if (
    !hasVideoVariant ||
    !audioTracks.some((track) => track.objectId !== null)
  ) {
    return NoPlayableSourceReason.NOT_CONVERTED
  }
  return null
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

/** The video codec an RFC 6381 codec string names, undefined for audio or an unknown entry. */
export function videoCodecName(
  codec: string | null | undefined,
): 'h264' | 'hevc' | 'av1' | undefined {
  return codec ? SAMPLE_ENTRY_TO_VIDEO_CODEC[codec.split('.')[0]!] : undefined
}

/** The Dolby Vision profile a codec string such as dvh1.05.06 names, null for any other video. */
export function dolbyVisionProfile(
  codec: string | null | undefined,
): number | null {
  const [entry, profile] = codec?.split('.') ?? []
  return (entry === 'dvh1' || entry === 'dvhe') && profile
    ? Number(profile)
    : null
}

/** What a player decodes and displays, as the ladder rules read it. */
export function playerProfileFromWire(
  capabilities: PlaybackCapabilities,
): PlayerProfile {
  return {
    videoCodecs: capabilities.videoCodecs.map((codec) => codec.toLowerCase()),
    hdr: capabilities.hdr,
    dolbyVision: capabilities.dolbyVision,
    surround: capabilities.audioCodecs.some((codec) =>
      SURROUND_AUDIO_CODECS.includes(codec.toLowerCase()),
    ),
  }
}

/** The highest tier a client asks for, null for Auto. */
export function qualityCapFromWire(tier: QualityTier): QualityCap {
  return QUALITY_TIER_FROM_WIRE[tier] ?? null
}

export function qualityTierToWire(tier: QualityTierValue): QualityTier {
  return QUALITY_TIER_TO_WIRE[tier]
}

/** True when the capabilities list the video codec an RFC 6381 codec string names. */
export function supportsVideoCodec(
  capabilities: PlaybackCapabilities | undefined,
  codec: string | null | undefined,
): boolean {
  const name = videoCodecName(codec)
  return (
    name !== undefined &&
    (capabilities?.videoCodecs.some(
      (supported) => supported.toLowerCase() === name,
    ) ??
      false)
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
    ageRating: movie.ageRating ?? '',
    score: movie.tmdbScore ?? undefined,
    posterUrl: artUrl(movie.posterObjectId),
    backdropUrl: artUrl(movie.backdropObjectId),
    backdropFullUrl: artUrl(movie.backdropFullObjectId),
    progress: movie.progress ? progressToWire(movie.progress) : undefined,
    addedAt: movie.addedAt ? timestampFromDate(movie.addedAt) : undefined,
    available: movie.addedAt !== null,
  }
}

/** Fields a series summary and a series page share. */
export function seriesBaseFields(
  series: CatalogSeriesSummary,
  artUrl: ArtUrlSigner,
) {
  return {
    id: series.id,
    tmdbId: series.tmdbId,
    title: series.title,
    overview: series.overview,
    firstAirYear: series.firstAirYear ?? 0,
    ageRating: series.ageRating ?? '',
    score: series.tmdbScore ?? undefined,
    posterUrl: artUrl(series.posterObjectId),
    backdropUrl: artUrl(series.backdropObjectId),
    backdropFullUrl: artUrl(series.backdropFullObjectId),
    watchedEpisodeCount: series.watchedEpisodeCount,
    totalEpisodeCount: series.totalEpisodeCount,
    totalSizeBytes: series.totalSizeBytes,
    addedAt: series.addedAt ? timestampFromDate(series.addedAt) : undefined,
  }
}

/** A series summary as a CinemaService SeriesSummary message, not available when no episode has a file. */
export function seriesSummaryToWire(
  series: CatalogSeriesSummary,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof SeriesSummarySchema> {
  return {
    ...seriesBaseFields(series, artUrl),
    totalSizeBytes: series.totalSizeBytes,
    available: series.addedAt !== null,
  }
}

/** A genre as a CinemaService Genre message. */
export function genreToWire(genre: {
  id: string
  name: string
}): MessageInitShape<typeof GenreSchema> {
  return { id: genre.id, name: genre.name }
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
  return {
    tmdbSeriesId: series.tmdbId,
    title: series.title,
    firstAirYear: series.firstAirYear ?? 0,
    seasons: catalogSeasonSummariesToWire(series.seasons),
  }
}

/** TMDB season summaries in ascending season number, as CatalogSeasonSummary messages. */
export function catalogSeasonSummariesToWire(
  seasons: TmdbSeasonSummary[],
): MessageInitShape<typeof CatalogSeasonSummarySchema>[] {
  return [...seasons]
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
    .map((season) => ({
      seasonNumber: season.seasonNumber,
      name: season.name,
      episodeCount: season.episodeCount,
      airDate: season.airDate ?? '',
    }))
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
