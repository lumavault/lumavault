import * as React from 'react'
import type { RowData } from '@tanstack/react-table'
import { Button } from '#components/ui/button'
import { Checkbox } from '#components/ui/checkbox'
import { Label } from '#components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '#components/ui/popover'
import { Separator } from '#components/ui/separator'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Columns3Icon,
  RotateCcwIcon,
} from 'lucide-react'

import { columnLabel } from './column-label'
import { SELECT_COLUMN_ID } from './constants'
import type { DataTableInstance } from './features'
import { hasDataTableSelectColumn } from './select-column'

export interface DataTableColumnLayoutProps<TData extends RowData> {
  table: DataTableInstance<TData>
  freezeFirstColumn: boolean
  onFreezeFirstColumnChange: (freeze: boolean) => void
  /** Called by Reset, after column order and visibility go back to their defaults. */
  onReset?: () => void
}

/** Show, hide and reorder columns, and freeze the first one. */
export function DataTableColumnLayout<TData extends RowData>({
  table,
  freezeFirstColumn,
  onFreezeFirstColumnChange,
  onReset,
}: DataTableColumnLayoutProps<TData>) {
  const freezeId = React.useId()
  const columns = table
    .getAllLeafColumns()
    .filter((column) => column.id !== SELECT_COLUMN_ID)
  const hasSelect = hasDataTableSelectColumn(table)

  function move(columnId: string, offset: -1 | 1) {
    const order = columns.map((column) => column.id)
    const from = order.indexOf(columnId)
    const to = from + offset
    if (from < 0 || to < 0 || to >= order.length) return
    const [moved] = order.splice(from, 1)
    if (moved === undefined) return
    order.splice(to, 0, moved)
    table.setColumnOrder(hasSelect ? [SELECT_COLUMN_ID, ...order] : order)
  }

  return (
    <Popover>
      <PopoverTrigger
        render={<Button type="button" variant="outline" size="sm" />}
      >
        <Columns3Icon data-icon="inline-start" />
        Columns
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 gap-1 p-1.5">
        <p className="px-1.5 pt-1 pb-0.5 text-[0.625rem] font-semibold tracking-wider text-muted-foreground uppercase">
          Show and order
        </p>
        <ul className="flex flex-col">
          {columns.map((column, index) => {
            const label = columnLabel(column)
            const checkboxId = `${freezeId}-${column.id}`
            return (
              <li
                key={column.id}
                className="group/column flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/60"
              >
                <Checkbox
                  id={checkboxId}
                  checked={column.getIsVisible()}
                  disabled={!column.getCanHide()}
                  onCheckedChange={(checked) =>
                    column.toggleVisibility(Boolean(checked))
                  }
                />
                <Label
                  htmlFor={checkboxId}
                  className="min-w-0 flex-1 truncate font-normal"
                >
                  {label}
                </Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${label} up`}
                  disabled={index === 0}
                  onClick={() => move(column.id, -1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${label} down`}
                  disabled={index === columns.length - 1}
                  onClick={() => move(column.id, 1)}
                >
                  <ArrowDownIcon />
                </Button>
              </li>
            )
          })}
        </ul>
        <Separator className="my-1" />
        <div className="flex items-center gap-2 px-1.5 py-1">
          <Checkbox
            id={freezeId}
            checked={freezeFirstColumn}
            onCheckedChange={(checked) =>
              onFreezeFirstColumnChange(Boolean(checked))
            }
          />
          <Label htmlFor={freezeId} className="font-normal">
            Freeze first column
          </Label>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="justify-start text-muted-foreground"
          onClick={() => {
            table.resetColumnOrder(true)
            table.resetColumnVisibility()
            onFreezeFirstColumnChange(false)
            onReset?.()
          }}
        >
          <RotateCcwIcon data-icon="inline-start" />
          Reset layout
        </Button>
      </PopoverContent>
    </Popover>
  )
}
