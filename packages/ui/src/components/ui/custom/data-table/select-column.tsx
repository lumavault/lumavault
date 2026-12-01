import type { RowData } from '@tanstack/react-table'
import { Checkbox } from '#components/ui/checkbox'

import type { DataTableColumnDef } from './features'

const DATA_TABLE_SELECT_COLUMN_ID = 'select'

/** A leading checkbox column that selects rows one at a time or the whole page at once. */
export function createDataTableSelectColumn<
  TData extends RowData,
>(): DataTableColumnDef<TData> {
  return {
    id: DATA_TABLE_SELECT_COLUMN_ID,
    enableSorting: false,
    enableHiding: false,
    meta: { headerClassName: 'w-10' },
    header: ({ table }) => (
      <Checkbox
        aria-label="Select all rows on this page"
        checked={table.getIsAllPageRowsSelected()}
        indeterminate={
          table.getIsSomePageRowsSelected() &&
          !table.getIsAllPageRowsSelected()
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
