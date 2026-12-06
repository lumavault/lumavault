import { constructFilterFn, type RowData } from '@tanstack/react-table'
import { formatBytes } from '#lib/format-bytes'

import {
  EPOCH_SECONDS_CUTOFF,
  SELECT_FILTER_AUTO_MAX_OPTIONS,
} from './constants'
import type { DataTableFacetedFilterOption } from './faceted-filter'
import type { DataTableColumn } from './features'

export type DataTableFilterVariant = 'text' | 'number' | 'date' | 'select'

/** How a number filter reads its values. Bytes are typed in GB and shown as sizes. */
export type DataTableFilterUnit = 'bytes'

/** Inclusive numeric bounds. Either side may be left open. */
export interface DataTableNumberFilter {
  kind: 'number'
  min?: number
  max?: number
}

/** Inclusive calendar-day bounds as YYYY-MM-DD in local time. Either side may be left open. */
export interface DataTableDateFilter {
  kind: 'date'
  from?: string
  to?: string
}

/** Text filters are plain strings and select filters are arrays of option values. */
export type DataTableFilterValue =
  string | readonly string[] | DataTableNumberFilter | DataTableDateFilter

/** Known select options per column id, such as the ones a faceted filter already offers. */
export type DataTableKnownFilterOptions = Readonly<
  Record<string, readonly DataTableFacetedFilterOption[]>
>

export function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : undefined
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

/** Reads a Date, epoch seconds or milliseconds, an ISO string, or a protobuf Timestamp as epoch milliseconds. */
export function toEpochMs(value: unknown): number | undefined {
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isNaN(time) ? undefined : time
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    const n = Number(value)
    if (!Number.isFinite(n) || n === 0) return undefined
    return Math.abs(n) < EPOCH_SECONDS_CUTOFF ? n * 1000 : n
  }
  if (typeof value === 'string') {
    const time = Date.parse(value)
    return Number.isNaN(time) ? undefined : time
  }
  if (value && typeof value === 'object' && 'seconds' in value) {
    const { seconds, nanos } = value as { seconds: unknown; nanos?: unknown }
    const s = Number(seconds)
    if (!Number.isFinite(s) || s === 0) return undefined
    return s * 1000 + Math.floor(Number(nanos ?? 0) / 1e6)
  }
  return undefined
}

// Local midnight of a YYYY-MM-DD day, or of a later day by offset. Built from
// calendar parts so days that are 23 or 25 hours long around DST still line up.
function dayStart(isoDay: string, offsetDays = 0): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay)
  if (!match) return undefined
  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]) + offsetDays,
  ).getTime()
}

function isNumberFilter(value: unknown): value is DataTableNumberFilter {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    (value as { kind?: unknown }).kind === 'number'
  )
}

function isDateFilter(value: unknown): value is DataTableDateFilter {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    (value as { kind?: unknown }).kind === 'date'
  )
}

export function isEmptyFilterValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true
  if (Array.isArray(value)) return value.length === 0
  if (isNumberFilter(value))
    return value.min === undefined && value.max === undefined
  if (isDateFilter(value)) return !value.from && !value.to
  return false
}

function matchesFilter(dataValue: unknown, filterValue: unknown): boolean {
  if (Array.isArray(filterValue)) {
    if (Array.isArray(dataValue)) {
      return dataValue.some((item) => filterValue.includes(String(item)))
    }
    return filterValue.includes(String(dataValue ?? ''))
  }
  if (isNumberFilter(filterValue)) {
    const n = toNumber(dataValue)
    if (n === undefined) return false
    if (filterValue.min !== undefined && n < filterValue.min) return false
    if (filterValue.max !== undefined && n > filterValue.max) return false
    return true
  }
  if (isDateFilter(filterValue)) {
    const time = toEpochMs(dataValue)
    if (time === undefined) return false
    const from = filterValue.from ? dayStart(filterValue.from) : undefined
    const end = filterValue.to ? dayStart(filterValue.to, 1) : undefined
    if (from !== undefined && time < from) return false
    if (end !== undefined && time >= end) return false
    return true
  }
  const needle = String(filterValue).trim().toLowerCase()
  if (!needle) return true
  // Objects such as Timestamp messages would only match their "[object Object]" text.
  if (
    typeof dataValue === 'object' &&
    dataValue !== null &&
    !Array.isArray(dataValue)
  ) {
    return false
  }
  if (Array.isArray(dataValue)) {
    return dataValue.some((item) => String(item).toLowerCase().includes(needle))
  }
  return String(dataValue ?? '')
    .toLowerCase()
    .includes(needle)
}

/**
 * The default filter for every column. It reads the filter value's shape, so the
 * same column can be filtered by text, a set of options, or a numeric or date range.
 */
export const filterFn_dataTable = constructFilterFn({
  filter: (dataValue, filterValue) => matchesFilter(dataValue, filterValue),
  autoRemove: (value) => isEmptyFilterValue(value),
})

function firstValue<TData extends RowData>(
  column: DataTableColumn<TData, unknown>,
): unknown {
  for (const row of column.table.getCoreRowModel().flatRows) {
    const value = row.getValue(column.id)
    if (value !== undefined && value !== null && value !== '') return value
  }
  return undefined
}

// Keyed by the core row model, so the cache is dropped when the data changes.
const coreValuesCache = new WeakMap<object, Map<string, ReadonlySet<unknown>>>()

// Distinct values across every loaded row. Faceted values shrink with the other
// filters and the search, which would change a column's control mid-filter.
function coreUniqueValues<TData extends RowData>(
  column: DataTableColumn<TData, unknown>,
): ReadonlySet<unknown> {
  const model = column.table.getCoreRowModel()
  let byColumn = coreValuesCache.get(model)
  if (!byColumn) {
    byColumn = new Map()
    coreValuesCache.set(model, byColumn)
  }
  let values = byColumn.get(column.id)
  if (!values) {
    const unique = new Set<unknown>()
    for (const row of model.flatRows) {
      const value = row.getValue(column.id)
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== undefined && item !== null && item !== '') unique.add(item)
      }
    }
    values = unique
    byColumn.set(column.id, values)
  }
  return values
}

/**
 * Whether the table search reads this column. Only text is searched, since raw
 * numbers, epoch times and messages differ from what their cells show.
 */
export function getColumnCanSearch<TData extends RowData>(
  column: DataTableColumn<TData, unknown>,
): boolean {
  const variant = column.columnDef.meta?.filterVariant
  if (variant === 'number' || variant === 'date') return false
  const sample = firstValue(column)
  return typeof (Array.isArray(sample) ? sample[0] : sample) === 'string'
}

/** Picks the filter control for a column from its meta, or from the values it holds. */
export function getColumnFilterVariant<TData extends RowData>(
  column: DataTableColumn<TData, unknown>,
  knownOptions?: readonly DataTableFacetedFilterOption[],
): DataTableFilterVariant | undefined {
  if (!column.getCanFilter()) return undefined
  const meta = column.columnDef.meta
  if (meta?.filterVariant) return meta.filterVariant
  if (meta?.filterOptions?.length || knownOptions?.length) return 'select'
  if (Array.isArray(column.getFilterValue())) return 'select'

  const sample = firstValue(column)
  if (sample === undefined) return undefined
  if (sample instanceof Date) return 'date'
  if (typeof sample === 'boolean') return 'select'
  if (typeof sample === 'number' || typeof sample === 'bigint') return 'number'
  if (typeof sample === 'string') {
    const unique = coreUniqueValues(column).size
    const rows = column.table.getCoreRowModel().flatRows.length
    return unique > 1 &&
      unique <= SELECT_FILTER_AUTO_MAX_OPTIONS &&
      unique < rows
      ? 'select'
      : 'text'
  }
  if (typeof sample === 'object' && sample !== null && 'seconds' in sample)
    return 'date'
  return undefined
}

/** Options for a select filter: from meta, then the caller, then every loaded value plus any already picked. */
export function getColumnSelectOptions<TData extends RowData>(
  column: DataTableColumn<TData, unknown>,
  knownOptions?: readonly DataTableFacetedFilterOption[],
): readonly DataTableFacetedFilterOption[] {
  const fromMeta = column.columnDef.meta?.filterOptions
  if (fromMeta?.length) return fromMeta
  if (knownOptions?.length) return knownOptions
  const selected = column.getFilterValue()
  const values = new Set(
    [...coreUniqueValues(column)].map((value) => String(value)),
  )
  if (Array.isArray(selected)) {
    for (const value of selected) values.add(String(value))
  }
  return [...values]
    .sort((a, b) => a.localeCompare(b))
    .map((value) => ({
      value,
      label: value === 'true' ? 'Yes' : value === 'false' ? 'No' : value,
    }))
}

function formatNumber(value: number, unit?: DataTableFilterUnit): string {
  if (unit === 'bytes') return formatBytes(BigInt(Math.round(value)))
  return value.toLocaleString()
}

function formatDay(isoDay: string): string {
  const time = dayStart(isoDay)
  return time === undefined
    ? isoDay
    : new Date(time).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
}

/** A short human summary of a filter value, for chips such as "Role is Owner, Admin". */
export function describeFilterValue(
  value: unknown,
  options: readonly DataTableFacetedFilterOption[] = [],
  unit?: DataTableFilterUnit,
): string {
  if (Array.isArray(value)) {
    const labels = value.map(
      (item) =>
        options.find((option) => option.value === item)?.label ?? String(item),
    )
    return labels.length > 2
      ? `is any of ${labels.length}`
      : `is ${labels.join(', ')}`
  }
  if (isNumberFilter(value)) {
    if (value.min !== undefined && value.max !== undefined) {
      return `${formatNumber(value.min, unit)} – ${formatNumber(value.max, unit)}`
    }
    if (value.min !== undefined) return `≥ ${formatNumber(value.min, unit)}`
    if (value.max !== undefined) return `≤ ${formatNumber(value.max, unit)}`
    return 'any'
  }
  if (isDateFilter(value)) {
    if (value.from && value.to)
      return `${formatDay(value.from)} – ${formatDay(value.to)}`
    if (value.from) return `from ${formatDay(value.from)}`
    if (value.to) return `until ${formatDay(value.to)}`
    return 'any date'
  }
  return `contains “${String(value)}”`
}

export { isDateFilter, isNumberFilter }
