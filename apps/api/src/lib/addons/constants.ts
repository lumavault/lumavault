import type {
  AddonReleaseType,
  AddonResolution,
  AddonVideoCodec,
  LadderPreset,
  QualityPresetRule,
} from './types.js'

// Limits for every add-on call. The timeout covers one attempt, redirects included.
export const DEFAULT_ADDON_TIMEOUT_MS = 10_000
export const DEFAULT_ADDON_MAX_RESPONSE_BYTES = 1024 * 1024
export const DEFAULT_ADDON_MAX_REDIRECTS = 5

// Stremio add-ons publish their manifest at this path, and resources live beside it.
export const MANIFEST_PATH_SUFFIX = '/manifest.json'
export const STREAM_RESOURCE = 'stream'
export const META_RESOURCE = 'meta'

// Cinemeta is Stremio's own catalog. Stream add-ons such as Torrentio number episodes its way.
export const DEFAULT_CINEMETA_URL = 'https://v3-cinemeta.strem.io'
// Long series such as One Piece have a catalog entry over 1 MiB.
export const CINEMETA_MAX_RESPONSE_BYTES = 16 * 1024 * 1024
export const CINEMETA_CACHE_TTL_MS = 6 * 60 * 60 * 1000
export const CINEMETA_CACHE_MAX_ENTRIES = 100
export const IMDB_ID_PREFIX = 'tt'

export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
])

// IPv4 ranges that are never public: unspecified, RFC 1918, CGNAT, loopback, link-local
// (including the 169.254.169.254 metadata service), IETF and documentation blocks,
// benchmarking, multicast, and reserved space including broadcast.
export const BLOCKED_IPV4_SUBNETS: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

// IPv6 is allowed only inside global unicast space. Everything else, such as unspecified,
// loopback, unique-local, link-local, multicast, and IPv4-mapped or NAT64 forms, is refused.
export const GLOBAL_IPV6_SUBNET: readonly [string, number] = ['2000::', 3]

// Carve-outs inside global unicast: IETF protocol space (including Teredo), documentation,
// and 6to4, which embeds an IPv4 address that could be private.
export const BLOCKED_GLOBAL_IPV6_SUBNETS: ReadonlyArray<
  readonly [string, number]
> = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
]

// Matches a 40 character hex BitTorrent v1 info hash.
export const INFO_HASH_RE = /^[0-9a-f]{40}$/i
export const IMDB_ID_RE = /^tt\d{1,10}$/
export const TRACKER_SOURCE_PREFIX = 'tracker:'

// Spoken language (ISO 639-1) for each country flag add-ons put in stream names. India maps
// to Hindi, though Indian releases may also be Tamil, Telugu, or another language.
export const FLAG_LANGUAGES: Readonly<Record<string, string>> = {
  GB: 'en',
  US: 'en',
  AU: 'en',
  NZ: 'en',
  IE: 'en',
  FR: 'fr',
  DE: 'de',
  AT: 'de',
  ES: 'es',
  MX: 'es',
  AR: 'es',
  IT: 'it',
  PT: 'pt',
  BR: 'pt',
  NL: 'nl',
  RU: 'ru',
  UA: 'uk',
  PL: 'pl',
  CZ: 'cs',
  SK: 'sk',
  HU: 'hu',
  RO: 'ro',
  BG: 'bg',
  GR: 'el',
  TR: 'tr',
  SE: 'sv',
  NO: 'no',
  DK: 'da',
  FI: 'fi',
  HR: 'hr',
  RS: 'sr',
  LT: 'lt',
  LV: 'lv',
  EE: 'et',
  IL: 'he',
  SA: 'ar',
  AE: 'ar',
  EG: 'ar',
  IR: 'fa',
  IN: 'hi',
  BD: 'bn',
  PK: 'ur',
  CN: 'zh',
  TW: 'zh',
  HK: 'zh',
  JP: 'ja',
  KR: 'ko',
  TH: 'th',
  VN: 'vi',
  ID: 'id',
  MY: 'ms',
  PH: 'tl',
}

// Spoken language (ISO 639-1) for language words and tags found in release names, lower case.
export const WORD_LANGUAGES: Readonly<Record<string, string>> = {
  english: 'en',
  eng: 'en',
  hindi: 'hi',
  hin: 'hi',
  tamil: 'ta',
  tam: 'ta',
  telugu: 'te',
  tel: 'te',
  malayalam: 'ml',
  mal: 'ml',
  kannada: 'kn',
  bengali: 'bn',
  marathi: 'mr',
  punjabi: 'pa',
  french: 'fr',
  truefrench: 'fr',
  vff: 'fr',
  fra: 'fr',
  spanish: 'es',
  castellano: 'es',
  latino: 'es',
  esp: 'es',
  italian: 'it',
  ita: 'it',
  german: 'de',
  deu: 'de',
  russian: 'ru',
  rus: 'ru',
  ukrainian: 'uk',
  ukr: 'uk',
  japanese: 'ja',
  jpn: 'ja',
  korean: 'ko',
  kor: 'ko',
  chinese: 'zh',
  mandarin: 'zh',
  cantonese: 'zh',
  portuguese: 'pt',
  arabic: 'ar',
  turkish: 'tr',
  polish: 'pl',
  dutch: 'nl',
  thai: 'th',
}

// Pre-release copies the simple picker never downloads.
export const SKIPPED_RELEASE_TYPES: ReadonlySet<AddonReleaseType> = new Set([
  'cam',
  'telesync',
  'telecine',
  'screener',
])

// Resolutions the simple picker prefers, best first. Anything else ranks after these.
export const PREFERRED_RESOLUTIONS: readonly AddonResolution[] = [
  '1080p',
  '720p',
]

// The fewest seeders each health bucket takes, healthiest first: strong, OK, then weak.
// Below the last is dead, as is an unknown count. Buckets rank above release type and
// codec, so a near-dead torrent loses to a healthy one of the same quality tier.
export const SEEDER_HEALTH_BUCKETS: readonly number[] = [50, 5, 1]

// Language every title is accepted in besides its original language.
export const FALLBACK_LANGUAGE = 'en'

// Original languages of Indian films and shows. A Multi release of one usually carries several
// of these, such as Hindi, Tamil, and Telugu.
export const INDIAN_LANGUAGES: ReadonlySet<string> = new Set([
  'hi',
  'ta',
  'te',
  'ml',
  'kn',
  'bn',
  'mr',
  'pa',
])

// Ranked candidates stored per job, matching the 3 attempts a job gets.
export const STORED_CANDIDATE_COUNT = 3

// The preset Play now falls back to when no candidate is watchable. Other modes rank by the
// Super-Admin's quality settings.
export const PLAY_NOW_FALLBACK_PRESET = '1080p' satisfies LadderPreset

// The ASAP watchable floor from the quality spike. Sizes are GiB per hour of runtime.
export const ASAP_MIN_SEEDERS = 3
export const ASAP_MIN_GIB_PER_HOUR = 0.4
export const ASAP_UNKNOWN_RESOLUTION_MIN_GIB_PER_HOUR = 1
// Films released before this year may play at a lower resolution or from a DVD.
export const ASAP_OLD_FILM_BEFORE_YEAR = 1970

export const ASAP_RESOLUTIONS: ReadonlySet<AddonResolution> = new Set([
  '4320p',
  '2160p',
  '1440p',
  '1080p',
  '720p',
])
export const ASAP_OLD_FILM_RESOLUTIONS: ReadonlySet<AddonResolution> = new Set([
  ...ASAP_RESOLUTIONS,
  '576p',
])

// Where Play now puts a show's release with both wanted languages ahead of everything else.
export const BOTH_LANGUAGES_FIRST_RESOLUTIONS: ReadonlySet<AddonResolution> =
  new Set(['4320p', '2160p', '1440p', '1080p'])

// Disc releases, the only ones ASAP trusts when the name gives no resolution. Remuxes are
// left out since only the 4K Remux preset picks them.
export const DISC_RELEASE_TYPES: ReadonlySet<AddonReleaseType> = new Set([
  'bluray',
  'dvd',
])

// The relay serves only video every supported browser plays, and cannot re-encode at play
// speed, so Play now never picks these.
// HEVC is here because Firefox cannot play it and Chrome only with hardware support.
export const REENCODE_VIDEO_CODECS: ReadonlySet<AddonVideoCodec> = new Set([
  'hevc',
  'xvid',
  'divx',
])

// Quality presets, best first. Picking steps down this list when nothing matches, and an
// upgrade counts only when it climbs it. 4K Remux is opt-in and never a step-down target.
export const PRESET_LADDER: readonly LadderPreset[] = [
  '4k_remux',
  '4k',
  '1080p',
  '720p',
]

// Video codecs a preset takes, best first: H.264 plays in every browser, AV1 in most, and
// HEVC only in Safari or with hardware support. Null means the name gives no codec.
const PRESET_VIDEO_CODECS: readonly (AddonVideoCodec | null)[] = [
  'h264',
  'av1',
  'hevc',
  null,
]

// Encodes prefer WEB-DL, then BluRay. Null means the name gives no release type.
const ENCODE_RELEASE_TYPES: readonly (AddonReleaseType | null)[] = [
  'web',
  'bluray',
  'hdtv',
  'dvd',
  null,
]

// Size bands in GiB per hour of runtime. The remux band covers UHD disc copies, which run about
// 18 to 40 GiB per hour. An encode between its tier's minimum and full size is heavily
// compressed. The 4K and 1080p full sizes sit in the gap between such encodes and ordinary ones:
// offers cluster at 2 to 3 and again from 6 at 4K, and at 0.8 to 1.25 and again from 2.5 at
// 1080p. The 720p one is about half the 1080p one.
export const QUALITY_PRESETS: Readonly<
  Record<LadderPreset, QualityPresetRule>
> = {
  '4k_remux': {
    resolutions: ['2160p'],
    releaseTypes: ['remux'],
    videoCodecs: PRESET_VIDEO_CODECS,
    minGibPerHour: 15,
    fullSizeGibPerHour: 15,
    maxGibPerHour: 60,
  },
  '4k': {
    resolutions: ['2160p'],
    releaseTypes: ENCODE_RELEASE_TYPES,
    videoCodecs: PRESET_VIDEO_CODECS,
    minGibPerHour: 4,
    fullSizeGibPerHour: 6,
    maxGibPerHour: 30,
  },
  '1080p': {
    resolutions: ['1080p'],
    releaseTypes: ENCODE_RELEASE_TYPES,
    videoCodecs: PRESET_VIDEO_CODECS,
    minGibPerHour: 0.8,
    fullSizeGibPerHour: 1.5,
    maxGibPerHour: 12,
  },
  '720p': {
    resolutions: ['720p'],
    releaseTypes: ENCODE_RELEASE_TYPES,
    videoCodecs: PRESET_VIDEO_CODECS,
    minGibPerHour: 0.4,
    fullSizeGibPerHour: 0.8,
    maxGibPerHour: 4,
  },
}
