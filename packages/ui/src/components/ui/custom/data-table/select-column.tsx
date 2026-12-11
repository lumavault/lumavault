import type { RowData } from '@tanstack/react-table'
import { Checkbox } from '#components/ui/checkbox'

import { SELECT_COLUMN_ID } from './constants'
import type { DataTableColumnDef, DataTableInstance } from './features'

/** True when the table has the selection column. Checked without getColumn, which warns about missing ids. */
export function hasDataTableSelectColumn<TData extends RowData>(
  table: DataTableInstance<TData>,
): boolean {
  return table
    .getAllLeafColumns()
    .some((column) => column.id === SELECT_COLUMN_ID)
}

/** A leading checkbox column that selects rows one at a time or the whole page at once. */
export function createDataTableSelectColumn<
  TData extends RowData,
>(): DataTableColumnDef<TData> {
  return {
    id: SELECT_COLUMN_ID,
    enableSorting: false,
    enableHiding: false,
    meta: { headerClassName: 'w-10 min-w-10', cellClassName: 'w-10 min-w-10' },
    header: ({ table }) => (
      <Checkbox
        aria-label="Select all rows on this page"
        checked={table.getIsAllPageRowsSelected()}
        indeterminate={
          table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected()
        }
        onCheckedChange={(checked) => table.toggleAllPageRowsSelected(checked)}
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        aria-label="Select row"
        checked={row.getIsSelected()}
        disabled={!row.getCanSelect()}
        onCheckedChange={(checked) => row.toggleSelected(checked)}
      />
    ),
  }
}
