// Every URL path the API serves or links to, in one place.

// Served by this API.
export const HEALTH_PATH = '/healthz'
export const READY_PATH = '/readyz'
export const RPC_PREFIX = '/api/rpc'

// Token-protected checks the NAS monitor polls: disk space and downloader contact.
export const STATUS_DISK_PATH = '/status/disk'
export const STATUS_DOWNLOADER_PATH = '/status/downloader'

// Cinema catalog posters and backdrops, proxied from TMDB so clients never load TMDB links.
export const CINEMA_CATALOG_IMAGE_PATH = '/api/cinema/catalog-images'

// Cinema HLS master and media playlists, HMAC-signed so media elements can load them without Bearer headers.
export const CINEMA_HLS_PATH = '/api/cinema/hls'

// Signed links that save one viewer's Cinema watch progress on one title, for players with no login.
export const CINEMA_PROGRESS_PATH = '/api/cinema/progress'

// Better Auth is mounted under this path.
export const AUTH_BASE_PATH = '/api/auth'

// Better Auth routes clients may never call. IamService does these actions server-side.
export const LOCKED_AUTH_PREFIXES = ['/organization/', '/admin/'] as const

// Portal pages. A household creation invite link is the Portal URL, this path, and the invite's secret.
export const HOUSEHOLD_INVITE_PATH = '/invite/household/'

// A member invite link is the Portal URL, this path, and the invite's ID.
export const MEMBER_INVITE_PATH = '/invite/member/'
