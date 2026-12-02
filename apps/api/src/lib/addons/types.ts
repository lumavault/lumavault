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

export type AddonStreamTarget =
  | { kind: 'movie'; imdbId: string }
  | { kind: 'series'; imdbId: string; season: number; episode: number }

export type AddonCandidateSource =
  | { kind: 'url'; url: string }
  | {
      kind: 'torrent'
      infoHash: string
      fileIndex: number | null
      trackers: string[]
    }

export type AddonResolution = '2160p' | '1080p' | '720p' | '480p'
export type AddonVideoCodec = 'av1' | 'hevc' | 'h264'
export type AddonHdr = 'dolby_vision' | 'hdr10plus' | 'hdr10' | 'hdr'

/** One place a title can be fetched from. Server-side only: viewers never see these. */
export interface AddonCandidate {
  source: AddonCandidateSource
  /** Raw stream name and title text from the add-on, for the Portal. */
  label: string
  filename: string | null
  resolution: AddonResolution | null
  videoCodec: AddonVideoCodec | null
  hdr: AddonHdr | null
  sizeBytes: number | null
  seeders: number | null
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
}

export interface AddonClientOptions {
  /**
   * Hosts allowed even when they point at private addresses, for self-hosted add-ons.
   * Each entry is a hostname, an IP address, or a CIDR range such as 10.0.0.0/8.
   */
  allowList?: string[]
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
