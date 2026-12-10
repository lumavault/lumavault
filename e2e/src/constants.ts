export const DEFAULT_ADMIN_DATABASE_URL =
  'postgres://lumavault:lumavault@localhost:5432/lumavault'

// Fixed secrets (>= 32 bytes) shared across checkpoints, forks, and live replays so
// signed session cookies and storage tickets remain valid after forking.
export const FLOW_BETTER_AUTH_SECRET =
  'lumaflow-fixed-better-auth-secret-0123456789abcdef'
export const FLOW_TICKET_SECRET =
  'lumaflow-fixed-ticket-secret-0123456789abcdef0123'
export const FLOW_SERVICE_KEY =
  'lumaflow-fixed-service-key-0123456789abcdef012345'
export const FLOW_RELAY_SECRET =
  'lumaflow-fixed-relay-secret-0123456789abcdef01234'
// No relay runs in flows; the API only needs an address to build links.
export const FLOW_RELAY_URL = 'http://localhost:8081'

export const DATABASE_NAME = 'main'
export const GATEWAY_DIR_NAME = 'gateway'
export const PORT_NAMES = ['gateway', 'api', 'portal', 'smtp'] as const

export const GATEWAY_HEALTH_PATH = '/healthz'
export const API_HEALTH_PATH = '/healthz'
export const RUNTIME_CONFIG_GLOBAL = '__LUMAVAULT_CONFIG__'

export const DEFAULT_HEALTH_TIMEOUT_MS = 15_000
export const DEFAULT_MAIL_WAIT_TIMEOUT_MS = 10_000
export const PROCESS_LOG_TAIL_BYTES = 8_192

export const AMBIENT_API_ENV_TO_CLEAR = [
  'LUMAVAULT_ADMIN_EMAIL',
  'LUMAVAULT_COOKIE_DOMAIN',
  'LUMAVAULT_TRUSTED_PROXIES',
  'HOST',
  'LUMAVAULT_MAIL_FROM',
  'TMDB_API_KEY',
  'DB_SCHEMA',
] as const

export const AMBIENT_GATEWAY_ENV_TO_CLEAR = [
  'LUMAVAULT_ADDR',
  'LUMAVAULT_DATA_DIR',
  'LUMAVAULT_GC_INTERVAL',
  'LUMAVAULT_GC_GRACE_PERIOD',
] as const
