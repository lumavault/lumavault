// A new household gets this many seats unless the Super-Admin sets another limit.
export const DEFAULT_MEMBER_LIMIT = 4

// The largest storage cap the bigint column holds.
export const MAX_STORAGE_CAP_BYTES = 2n ** 63n - 1n

// The household made at first-run setup has no practical cap. The Super-Admin can lower it later.
export const SETUP_STORAGE_CAP_BYTES = MAX_STORAGE_CAP_BYTES

// The largest member limit the integer column holds.
export const MAX_MEMBER_LIMIT = 2 ** 31 - 1

// A household creation invite can be redeemed for this long.
export const HOUSEHOLD_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

// Media apps a household can have enabled. Matches the App enum in iam.proto.
export const IAM_APPS = ['photos', 'cinema', 'arcade'] as const
export type IamApp = (typeof IAM_APPS)[number]

// Secrets such as invite tokens and device secrets are stored as lowercase hex SHA-256.
export const SECRET_HASH_PATTERN = '^[0-9a-f]{64}$'

// The short id inside an API key: 8 random bytes as lowercase hex, shown in the Portal list.
export const API_KEY_SHORT_ID_PATTERN = '^[0-9a-f]{16}$'

// What a key may reach. A Super-Admin key acts as its owner on every RPC. A downloader key
// acts as its owner too, but only on the RPCs the downloader calls, so a break-in on the
// downloader host cannot take over the instance.
export const API_KEY_KIND_SUPER_ADMIN = 'super_admin'
export const API_KEY_KIND_DOWNLOADER = 'downloader'
export const API_KEY_KINDS = [
  API_KEY_KIND_SUPER_ADMIN,
  API_KEY_KIND_DOWNLOADER,
] as const
export type ApiKeyKind = (typeof API_KEY_KINDS)[number]

// The instance settings table holds exactly one row with this ID.
export const INSTANCE_SETTINGS_ID = 1

// A member invite can be used for this long.
export const MEMBER_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

// Apple TV pairing codes: 6 characters from 32 with no lookalikes (no 0, 1, I, or O).
export const PAIRING_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
export const PAIRING_CODE_LENGTH = 6
export const PAIRING_TTL_MS = 10 * 60 * 1000
export const PAIRING_POLL_INTERVAL_SECONDS = 5
export const PAIRING_DEVICE_NAME_MAX_LENGTH = 100
// Polls with a wrong device secret before the pairing is burned.
export const PAIRING_MAX_FAILED_ATTEMPTS = 5
// A new code that collides with a pending one is redrawn this many times before giving up.
export const PAIRING_CODE_DRAWS = 5

// Pairing rate limits, as a count per window: starts and polls per IP, approvals per user.
// A TV polling every 5 seconds uses 120 polls per window.
export const PAIRING_RATE_WINDOW_MS = 10 * 60 * 1000
export const PAIRING_STARTS_PER_WINDOW = 10
export const PAIRING_POLLS_PER_WINDOW = 300
export const PAIRING_APPROVALS_PER_WINDOW = 20
