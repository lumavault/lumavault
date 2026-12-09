import type {
  TmdbMediaKind,
  TmdbMovieDetails,
  TmdbSearchResult,
  TmdbSeasonDetails,
  TmdbSeriesDetails,
} from '#/lib/tmdb/index.js'

export type ParsedMediaFilename =
  | { kind: 'movie'; title: string; year: number | null }
  | {
      kind: 'episode'
      title: string
      year: number | null
      seasonNumber: number
      episodeNumber: number
    }

export interface SweepTmdbCache {
  search(query: string, kind: TmdbMediaKind): Promise<TmdbSearchResult[]>
  getMovie(tmdbId: number): Promise<TmdbMovieDetails | null>
  getSeries(tmdbId: number): Promise<TmdbSeriesDetails | null>
  getSeason(
    tmdbSeriesId: number,
    seasonNumber: number,
  ): Promise<TmdbSeasonDetails | null>
}

export interface MatchSweepSummary {
  matched: number
  skipped: number
  stoppedByCatalogError: boolean
}

export interface MatchSweepOptions {
  batchSize?: number
  now?: () => number
  shouldStop?: () => boolean
  skipFileIds?: ReadonlySet<string>
  onFileUncertain?: (mediaFileId: string) => void
  onError?: (err: unknown) => void
}

export interface MatchRunOptions {
  /** Clears the uncertain-file retry backoff before running this pass. */
  bypassUncertainBackoff?: boolean
}

export interface CinemaMatcher {
  start(): void
  /** Runs one matching pass immediately and resolves when it finishes. */
  runOnce(options?: MatchRunOptions): Promise<MatchSweepSummary>
  /** Stops scheduling sweeps and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface CinemaMatcherOptions {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
  batchSize?: number
  uncertainRetryMs?: number
  now?: () => number
  onError?: (err: unknown) => void
}
