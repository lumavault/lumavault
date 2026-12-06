import type { RowData } from '@tanstack/react-table'

import type { DataTableColumn } from './features'

/** The name menus and filter chips show for a column: its meta label, its text header, or its id in words. */
export function columnLabel<TData extends RowData>(
  column: DataTableColumn<TData, unknown>,
): string {
  const meta = column.columnDef.meta
  if (meta?.label) return meta.label
  const header = column.columnDef.header
  if (typeof header === 'string') return header
  return column.id
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .replace(/^./, (first) => first.toUpperCase())
}
