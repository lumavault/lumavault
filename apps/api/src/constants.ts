export const DEFAULT_PORT = 4000

// Loopback, so only this machine reaches the API unless HOST says otherwise.
export const DEFAULT_HOST = '127.0.0.1'

// Connect messages larger than this are rejected before they reach a handler.
export const RPC_READ_MAX_BYTES = 1 << 20

// What callers see in place of an unexpected RPC error, whose own text stays in the server log.
export const RPC_INTERNAL_MESSAGE = 'internal error'
export const RPC_TIMEOUT_MESSAGE = 'request timed out'

// HMAC keys shorter than this are refused outside tests.
export const MIN_SECRET_BYTES = 32

// How long shutdown waits for open requests before closing the database anyway.
export const SHUTDOWN_TIMEOUT_MS = 10_000

// The oldest Cinema Apple app this server still works with, sent in the health reply. An older app
// asks the person to update. The promise is one milestone release back, fix releases not counted,
// so raise it in the same change that raises MARKETING_VERSION in the Cinema Xcode project.
export const OLDEST_APP_VERSION = '0.1.0'

// The readiness check gives Postgres this long to answer, below the 3 second container healthcheck.
export const READY_DB_TIMEOUT_MS = 2_000

// Folders under src whose files may export a module to load at startup.
export const MODULE_DIRS = ['auth', 'routers', 'workers'] as const

export const CORS_ALLOW_METHODS = ['GET', 'POST', 'OPTIONS']
export const CORS_ALLOW_HEADERS = [
  'Authorization',
  'Content-Type',
  'Connect-Protocol-Version',
  'Connect-Timeout-Ms',
  'Connect-Accept-Encoding',
  'Connect-Content-Encoding',
]
export const CORS_EXPOSE_HEADERS = [
  'Connect-Content-Encoding',
  'Set-Auth-Token',
  'X-Request-Id',
]

// Ties log lines for one request together across the API, Gateway, and downloader. An incoming
// id longer than the cap, or with characters other than letters, digits, dash, or underscore,
// is replaced.
export const REQUEST_ID_HEADER = 'X-Request-Id'
export const REQUEST_ID_MAX_LENGTH = 64

// Client address used for rate limits when the server cannot tell who is calling.
export const UNKNOWN_CLIENT_IP = 'unknown'

// Shortest chunk GC grace the Storage Gateway accepts, matching MinGCGracePeriod in core.
export const STORAGE_GC_MIN_GRACE_MS = 60 * 60 * 1000
