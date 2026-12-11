import type { DataTableDensity } from './density'

/** Epoch values below this are read as seconds, above it as milliseconds (1973 vs year 5138). */
export const EPOCH_SECONDS_CUTOFF = 1e11

/** A string column with at most this many distinct values gets a select filter by default. */
export const SELECT_FILTER_AUTO_MAX_OPTIONS = 8

/** Page size used while the maximized view is open, so every loaded row shows at once. */
export const EXPANDED_PAGE_SIZE = Number.MAX_SAFE_INTEGER

export const DENSITY_STORAGE_KEY = 'lumavault.data-table.density'

export const DEFAULT_DENSITY: DataTableDensity = 'comfortable'

export const DENSITY_CELL_CLASSES: Record<DataTableDensity, string> = {
  compact: 'py-1',
  comfortable: 'py-2',
  spacious: 'py-3.5',
}

export const DENSITY_HEAD_CLASSES: Record<DataTableDensity, string> = {
  compact: 'h-8',
  comfortable: 'h-10',
  spacious: 'h-11',
}

export const SELECT_COLUMN_ID = 'select'

/** Byte filters are typed in this unit; it matches the 1024 based GB that formatBytes prints. */
export const BYTE_FILTER_UNIT_BYTES = 1024 ** 3

export const BYTE_FILTER_UNIT_LABEL = 'GB'

/** Key that focuses a table's server search box when the page opts in. */
export const SERVER_SEARCH_KEYS = '/'
