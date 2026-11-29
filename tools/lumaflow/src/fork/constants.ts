export const DB_PREFIX = 'lf_'
export const DB_ID_HEX_LENGTH = 16
export const MAX_PG_IDENTIFIER_LENGTH = 63

// Two-integer Postgres advisory lock key for serializing template database clones.
export const PG_CLONE_LOCK_KEY_1 = 0x6c756d61
export const PG_CLONE_LOCK_KEY_2 = 0x666c6f77

export const DEFAULT_STOP_TIMEOUT_MS = 10_000
export const DEFAULT_HEALTH_TIMEOUT_MS = 15_000
export const DEFAULT_HEALTH_INTERVAL_MS = 100
export const DEFAULT_DRAIN_TIMEOUT_MS = 5_000
export const DEFAULT_DRAIN_INTERVAL_MS = 50

export const ORIGIN_TOKEN_PREFIX = '{{origin:'
export const ORIGIN_TOKEN_SUFFIX = '}}'

export const STATE_SUBDIRS = {
  leases: 'leases',
  checkpoints: 'checkpoints',
  branches: 'branches',
} as const

export const CHECKPOINT_MANIFEST_FILE = 'manifest.json'
export const BROWSER_STATE_FILE = 'browser.json'
export const DEFAULT_STATE_DIR_NAME = '.lumaflow'
