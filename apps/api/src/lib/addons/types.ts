export type AddonMediaKind = 'movie' | 'series'

export type AddonErrorReason =
  'blocked' | 'timeout' | 'too_large' | 'unavailable' | 'invalid'

/** Typed failure from add-on calls so callers can tell a refused link from a broken add-on. */
export class AddonError extends Error {
  readonly reason: AddonErrorReason
  readonly status?: number

  constructor(
    reason: AddonErrorReason,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, { cause: options?.cause })
    this.name = 'AddonError'
    this.reason = reason
    this.status = options?.status
  }
}

export interface AddonManifest {
  id: string
  name: string
  version: string
  description: string
  /** Media kinds the add-on serves streams for. Never empty for a manifest that loaded. */
  streamKinds: AddonMediaKind[]
}

/** What to ask for. The title is the movie or series name, used to check each stream. */
export type AddonStreamTarget =
  | {
      kind: 'movie'
      imdbId: string
      title: string
      /** Release year from TMDB, to turn away a different film that shares the name. */
      year: number | null
    }
  | {
      kind: 'series'
      imdbId: string
      title: string
      season: number
      episode: number
      /** From TMDB, to turn away a file named after another episode. Null when unknown. */
      episodeTitles: AddonEpisodeTitles | null
    }

/** The requested episode's title and the titles of the other episodes in its season. */
export interface AddonEpisodeTitles {
  wanted: string
  others: string[]
}

/** One series episode as Cinemeta numbers it. */
export interface AddonEpisode {
  season: number
  episode: number
  /** UTC air date (YYYY-MM-DD), or null when unknown. */
  released: string | null
}

export type AddonCandidateSource =
  | { kind: 'url'; url: string }
  | {
      kind: 'torrent'
      infoHash: string
      fileIndex: number | null
      trackers: string[]
    }

export type AddonResolution =
  | '4320p'
  | '2160p'
  | '1440p'
  | '1080p'
  | '720p'
  | '576p'
  | '540p'
  | '480p'
  | '400p'
  | '360p'
/** Where a release came from. Cam, TeleSync, TeleCine, and screener are pre-release copies. */
export type AddonReleaseType =
  | 'cam'
  | 'telesync'
  | 'telecine'
  | 'screener'
  | 'remux'
  | 'bluray'
  | 'web'
  | 'hdtv'
  | 'dvd'
export type AddonVideoCodec = 'av1' | 'hevc' | 'h264' | 'xvid' | 'divx'
export type AddonAudioCodec =
  'aac' | 'ac3' | 'eac3' | 'dts' | 'truehd' | 'flac' | 'opus' | 'mp3'
/** File format, from the file extension. */
export type AddonContainer = 'mp4' | 'mkv' | 'webm' | 'avi' | 'ts'
export type AddonHdr = 'dolby_vision' | 'hdr10plus' | 'hdr10' | 'hdr'
/** Whether a torrent stream is a single episode, a season pack, or a complete series pack. */
export type AddonPackScope = 'episode' | 'season' | 'series'
/** Whether sizeBytes measures one selected file or the whole pack torrent. */
export type AddonSizeScope = 'file' | 'pack'

/** One place a title can be fetched from. Server-side only: viewers never see these. */
export interface AddonCandidate {
  source: AddonCandidateSource
  /** Raw stream name and title text from the add-on, for the Portal. */
  label: string
  filename: string | null
  /** Always null for pre-release copies, whatever the name claims. */
  resolution: AddonResolution | null
  releaseType: AddonReleaseType | null
  /** Upscaled from a lower resolution, so the resolution overstates the real detail. */
  upscaled: boolean
  is3d: boolean
  /** Spoken languages as ISO 639-1 codes, from flags and language words. */
  languages: string[]
  /** Marked Multi Audio or Dual Audio, with more audio tracks than the flags may show. */
  multiAudio: boolean
  /**
   * Whether the stream names the requested title. False for another film in a pack, and for
   * a file named after another episode of the season.
   */
  titleMatch: boolean
  videoCodec: AddonVideoCodec | null
  audioCodec: AddonAudioCodec | null
  container: AddonContainer | null
  hdr: AddonHdr | null
  sizeBytes: number | null
  sizeScope: AddonSizeScope | null
  seeders: number | null
  packScope: AddonPackScope | null
  releaseGroup: string | null
  bingeGroup: string | null
}

/**
 * A quality target. 4K Remux is the untouched disc copy, 4K, 1080p, and 720p are encodes,
 * and Play now is the watchable floor for streaming while a title downloads.
 */
export type QualityPreset = '4k_remux' | '4k' | '1080p' | '720p' | 'play_now'

/** The presets a stored copy can match, which upgrades climb. Play now is not one. */
export type LadderPreset = Exclude<QualityPreset, 'play_now'>

/** What a candidate needs to match a preset. Lists are in order of preference, best first. */
export interface QualityPresetRule {
  resolutions: readonly AddonResolution[]
  releaseTypes: readonly (AddonReleaseType | null)[]
  videoCodecs: readonly (AddonVideoCodec | null)[]
  minGibPerHour: number
  /**
   * A release under this many GiB per hour is small for the tier. Where small releases do not
   * count, it is the tier's floor in place of minGibPerHour.
   */
  fullSizeGibPerHour: number
  maxGibPerHour: number
}

/** Technical release traits from a previously successful download of a series. */
export interface ShowLayoutEntry {
  releaseType: AddonReleaseType | null
  videoCodec: string | null
  container: string | null
}

/**
 * Release layout traits learned from previous good downloads for the same series,
 * used to prefer matching packs or releases on later seasons.
 */
export interface ShowLayoutPreference {
  /** Release group names (lowercased) that previously succeeded for this series. */
  releaseGroups: ReadonlySet<string>
  /** Add-on binge group identifiers that previously succeeded for this series. */
  bingeGroups: ReadonlySet<string>
  /** Technical layout signatures from good release history rows for this series. */
  layouts: readonly ShowLayoutEntry[]
}

/** What the picker knows about the request and the requested title. */
export interface CandidateContext {
  /** The preset to rank by. Picking steps down to lower presets when nothing matches. */
  preset: QualityPreset
  /** The title's original language as an ISO 639-1 code, or null when unknown. */
  originalLanguage: string | null
  /**
   * The title's main audio as an ISO 639-1 code. Inside a quality tier, releases with it and
   * the second wanted language rank first, then ones with it alone. The second is English, or
   * the original language when the main audio is English. Null, omitted, or English on an
   * English title leaves ranking as it is.
   */
  audioLanguage?: string | null
  /** Stop when the language is missing: drops releases that name only other languages. */
  stopWhenAudioMissing?: boolean
  /** True for shows: both wanted languages beat a higher quality, down to 1080p. */
  bothLanguagesFirst?: boolean
  /** Release year from TMDB, or null when unknown. Older films get a lower Play now floor. */
  releaseYear: number | null
  /** Runtime in minutes from TMDB, or null when unknown. Sizes are judged per hour of it. */
  runtimeMinutes: number | null
  /** Lowercased info hashes that previously succeeded for this movie or series season. */
  preferredInfoHashes?: ReadonlySet<string>
  /** Lowercased info hashes that previously failed for this movie or series season. */
  badInfoHashes?: ReadonlySet<string>
  /**
   * Languages each release was found to lack, by lowercased info hash. Ranking leaves them alone;
   * replacing a stored copy skips those releases.
   */
  lackedAudio?: ReadonlyMap<string, ReadonlySet<string>>
  /** Proven release layout from earlier good downloads of the same series. */
  preferredLayout?: ShowLayoutPreference | null
  /** True for series episodes, so season and series packs rank ahead of single episodes. */
  preferSeasonPacks?: boolean
}

/**
 * The first rule that turned a candidate away. The first eight apply in both modes; the
 * rest are the Play now floor: low_bitrate is too few GiB per hour of runtime, and
 * low_resolution covers a resolution below the floor or an unknown one off a small or
 * non-disc release.
 */
export type CandidateDropReason =
  | 'wrong_title'
  | 'stereo_3d'
  | 'upscaled'
  | 'release_type'
  | 'language'
  | 'not_torrent'
  | 'few_seeders'
  | 'unknown_size'
  | 'needs_reencode'
  | 'low_bitrate'
  | 'low_resolution'

/** Rank counts from 1. Only stored candidates are tried by the downloader. */
export type CandidateVerdict =
  | { kind: 'stored'; rank: number }
  | { kind: 'not_stored'; rank: number }
  | { kind: 'dropped'; reason: CandidateDropReason }

export interface RankedCandidate {
  candidate: AddonCandidate
  verdict: CandidateVerdict
  /** Set only when the Play now fallback ran: the floor rule this ranked candidate failed. */
  playNowReason?: CandidateDropReason
  /**
   * Set when only its size keeps this ranked candidate out of a tier, as too small per hour of
   * runtime, so it ranks after every tier.
   */
  belowSizeFloor?: true
}

/** Every offered candidate, ranked ones first by rank, then dropped ones in offered order. */
export interface CandidateRanking {
  candidates: RankedCandidate[]
  /** A Play now job found nothing watchable and was ranked by Download rules instead. */
  usedFallback: boolean
}

/** Resolves a hostname to every address it points at. Tests swap this to fake DNS. */
export type AddonResolver = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>

export interface AddonClient {
  /** Loads a manifest and checks that it serves streams for movies or series. */
  getManifest(manifestUrl: string): Promise<AddonManifest>
  /** Lists stream candidates for a movie or one episode, skipping streams it cannot use. */
  getStreams(
    manifestUrl: string,
    target: AddonStreamTarget,
  ): Promise<AddonCandidate[]>
  /** Lists a series' episodes from Cinemeta, numbered the way stream add-ons expect. Cached in memory. */
  getSeriesEpisodes(imdbId: string): Promise<AddonEpisode[]>
}

export interface AddonClientOptions {
  /**
   * Hosts allowed even when they point at private addresses, for self-hosted add-ons.
   * Each entry is a hostname, an IP address, or a CIDR range such as 10.0.0.0/8.
   */
  allowList?: string[]
  /** Cinemeta's base URL. Tests point it at a local server. */
  cinemetaUrl?: string
  timeoutMs?: number
  maxResponseBytes?: number
  maxRedirects?: number
  resolve?: AddonResolver
  maxRetries?: number
  initialBackoffMs?: number
  maxBackoffMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}
