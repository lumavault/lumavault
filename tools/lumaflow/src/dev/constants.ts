import { DEFAULT_STATE_DIR_NAME } from '../fork/constants'

// Dev copies use their own prefix, so the flow sweep (which owns lf_) never drops them and the
// dev sweep never drops flow databases.
export const DEV_DB_PREFIX = 'lvdev_'
export const GOLDEN_SUFFIX = 'golden'
export const GOLDEN_NEXT_SUFFIX = 'golden_next'

// The main checkout's database, the source of every snapshot.
export const MAIN_DB = 'lumavault'
// The database the admin connection uses, so it never shows up as a client of MAIN_DB.
export const MAINTENANCE_DB = 'postgres'
// Postgres error code for a source database that a client is using during a template copy.
export const PG_OBJECT_IN_USE = '55006'
export const DEFAULT_DATABASE_URL =
  'postgres://lumavault:lumavault@localhost:5432/lumavault'

// Folders, relative to the main checkout.
export const DATA_DIR_NAME = '.lumavault'
export const GOLDEN_DIR_NAME = '.lumavault-golden'
export const GOLDEN_NEXT_DIR_NAME = '.lumavault-golden-next'
export const FORKS_DIR = `${DEFAULT_STATE_DIR_NAME}/dev/forks`

// Download job statuses that would make a fork's downloader start real downloads.
export const ACTIVE_DOWNLOAD_STATUSES = ['queued', 'downloading'] as const
export const CANCELLED_DOWNLOAD_STATUS = 'cancelled'
