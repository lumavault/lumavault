import * as React from 'react'
import { FlexRender, type RowData } from '@tanstack/react-table'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table'
import { cn } from '#lib/utils'

import {
  DENSITY_CELL_CLASSES,
  DENSITY_HEAD_CLASSES,
  SELECT_COLUMN_ID,
} from './constants'
import type { DataTableDensity } from './density'
import type { DataTableInstance, DataTableRow } from './features'

export interface DataTableGridProps<TData extends RowData> {
  table: DataTableInstance<TData>
  rows: ReadonlyArray<DataTableRow<TData>>
  emptyMessage: React.ReactNode
  density?: DataTableDensity
  /** Keeps the header row in view while the surrounding element scrolls. */
  stickyHeader?: boolean
  /** Keeps the selection column and the first data column in view while scrolling sideways. */
  freezeFirstColumn?: boolean
  cursorRowId?: string | null
  isRowActive?: (row: DataTableRow<TData>) => boolean
  onRowClick?: (row: DataTableRow<TData>) => void
  containerClassName?: string
}

const FROZEN_CELL =
  'sticky z-10 bg-background group-hover/row:bg-muted group-data-[state=selected]/row:bg-muted group-data-[cursor=true]/row:bg-accent'

interface FrozenLayout {
  freezeFirstColumn: boolean
  hasSelectColumn: boolean
  firstDataColumnId: string | undefined
}

function frozenClass(
  columnId: string,
  layout: FrozenLayout,
): string | undefined {
  if (!layout.freezeFirstColumn) return undefined
  if (columnId === SELECT_COLUMN_ID) return cn(FROZEN_CELL, 'left-0')
  if (columnId === layout.firstDataColumnId) {
    return cn(
      FROZEN_CELL,
      layout.hasSelectColumn ? 'left-10' : 'left-0',
      'shadow-[inset_-1px_0_0_0_var(--border)]',
    )
  }
  return undefined
}

interface GridRowProps<TData extends RowData> extends FrozenLayout {
  row: DataTableRow<TData>
  cells: ReturnType<DataTableRow<TData>['getVisibleCells']>
  density: DataTableDensity | undefined
  isCursor: boolean
  isSelected: boolean
  isActive: boolean
  onRowClick: ((row: DataTableRow<TData>) => void) | undefined
}

function GridRow<TData extends RowData>({
  row,
  cells,
  density,
  isCursor,
  isSelected,
  isActive,
  onRowClick,
  ...layout
}: GridRowProps<TData>) {
  return (
    <TableRow
      data-row-id={row.id}
      data-state={isSelected ? 'selected' : undefined}
      data-cursor={isCursor ? 'true' : undefined}
      aria-current={isCursor ? 'true' : undefined}
      className={cn(
        'group/row',
        isActive && 'bg-muted',
        onRowClick && 'cursor-pointer',
        isCursor &&
          'bg-accent shadow-[inset_2px_0_0_0_var(--primary)] hover:bg-accent',
      )}
      onClick={onRowClick ? () => onRowClick(row) : undefined}
    >
      {cells.map((cell) => (
        <TableCell
          key={cell.id}
          className={cn(
            density && DENSITY_CELL_CLASSES[density],
            cell.column.columnDef.meta?.cellClassName,
            frozenClass(cell.column.id, layout),
          )}
        >
          <FlexRender cell={cell} />
        </TableCell>
      ))}
    </TableRow>
  )
}

// Rows render again only when their own props change, so moving the row cursor
// redraws two rows instead of the whole table. Cells change with the column
// defs, and rows change with the data.
const MemoGridRow = React.memo(GridRow) as typeof GridRow

/** The header and body of a data table, shared by the inline and maximized views. */
export function DataTableGrid<TData extends RowData>({
  table,
  rows,
  emptyMessage,
  density,
  stickyHeader = false,
  freezeFirstColumn = false,
  cursorRowId = null,
  isRowActive,
  onRowClick,
  containerClassName,
}: DataTableGridProps<TData>) {
  const visibleColumns = table.getVisibleLeafColumns()
  const layout: FrozenLayout = {
    freezeFirstColumn,
    hasSelectColumn: visibleColumns[0]?.id === SELECT_COLUMN_ID,
    firstDataColumnId: visibleColumns.find(
      (column) => column.id !== SELECT_COLUMN_ID,
    )?.id,
  }

  return (
    <Table containerClassName={containerClassName}>
      <TableHeader
        className={cn(
          stickyHeader &&
            'sticky top-0 z-20 bg-background/95 shadow-[inset_0_-1px_0_0_var(--border)] backdrop-blur supports-backdrop-filter:bg-background/80',
        )}
      >
        {table.getHeaderGroups().map((headerGroup) => (
          <TableRow
            key={headerGroup.id}
            className="group/row hover:bg-transparent"
          >
            {headerGroup.headers.map((header) => (
              <TableHead
                key={header.id}
                className={cn(
                  density && DENSITY_HEAD_CLASSES[density],
                  header.column.columnDef.meta?.headerClassName,
                  frozenClass(header.column.id, layout),
                  freezeFirstColumn && 'group-hover/row:bg-background',
                )}
              >
                {header.isPlaceholder ? null : <FlexRender header={header} />}
              </TableHead>
            ))}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {rows.length > 0 ? (
          rows.map((row) => (
            <MemoGridRow
              key={row.id}
              row={row}
              cells={row.getVisibleCells()}
              density={density}
              isCursor={cursorRowId === row.id}
              isSelected={row.getIsSelected()}
              isActive={isRowActive?.(row) ?? false}
              onRowClick={onRowClick}
              {...layout}
            />
          ))
        ) : (
          <TableRow className="hover:bg-transparent">
            <TableCell
              colSpan={Math.max(visibleColumns.length, 1)}
              className="h-24 text-center text-muted-foreground"
            >
              {emptyMessage}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  )
}
