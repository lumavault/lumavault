// Ports and services make dev uses unless the environment or .env sets others.
export const DEFAULT_API_PORT = '4000'
export const DEFAULT_PORTAL_PORT = '3000'
export const DEFAULT_GATEWAY_PORT = '8080'
// The key scripts/dev.sh gives the Gateway and the API.
export const DEFAULT_SERVICE_KEY = 'dev-only-service-key-0123456789abcdef'
export const DEFAULT_MAILPIT_URL = 'http://localhost:8025'
export const DEFAULT_POSTGRES_USER = 'lumavault'
export const DEFAULT_POSTGRES_PASSWORD = 'lumavault'
export const DEFAULT_POSTGRES_DB = 'lumavault'

export const AUTH_PATH = '/api/auth'
export const RPC_PATH = '/api/rpc'
export const SUPER_ADMIN_ROLE = 'admin'
// URL hostnames, so IPv6 keeps its brackets.
export const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

// The verify link in a sign-in email, which signs the person in and sets the session cookie.
export const MAGIC_LINK_PATTERN =
  /https?:\/\/[^\s"<>]+\/magic-link\/verify\?[^\s"<>]+/

export const MAIL_WAIT_TIMEOUT_MS = 15_000
export const MAIL_POLL_INTERVAL_MS = 250
// Better Auth allows a few magic links per minute, so a second run right after the first waits.
export const RATE_LIMIT_MAX_WAIT_MS = 90_000
export const RATE_LIMIT_DEFAULT_WAIT_SECONDS = 10

// The Super-Admin a scenario creates when the stack has not been set up yet.
export const SETUP_ADMIN = {
  name: 'Seed Admin',
  email: 'seed-admin@example.test',
  password: 'seed-admin-password',
  householdName: 'Seed Admin Home',
} as const

export const SEED_HOUSEHOLD_NAME = 'Seed Household'
export const SEED_HOUSEHOLD_STORAGE_CAP_BYTES = 10n * 1024n ** 3n
// Room for the owner, the member, and one more invite while testing.
export const SEED_HOUSEHOLD_MEMBER_LIMIT = 4
export const SEED_OWNER = {
  name: 'Seed Owner',
  email: 'seed-owner@example.test',
} as const
export const SEED_MEMBER = {
  name: 'Seed Member',
  email: 'seed-member@example.test',
} as const
