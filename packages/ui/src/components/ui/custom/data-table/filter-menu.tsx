import type * as React from 'react'
import type { RowData } from '@tanstack/react-table'
import { Badge } from '#components/ui/badge'
import { Button } from '#components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '#components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '#components/ui/popover'
import {
  ArrowLeftIcon,
  CalendarIcon,
  HashIcon,
  ListChecksIcon,
  ListFilterIcon,
  TypeIcon,
} from 'lucide-react'

import { columnLabel } from './column-label'
import type { DataTableInstance } from './features'
import { FilterEditor } from './filter-editor'
import {
  getColumnFilterVariant,
  getColumnSelectOptions,
  type DataTableFilterVariant,
  type DataTableKnownFilterOptions,
} from './filters'

const VARIANT_ICONS: Record<
  DataTableFilterVariant,
  React.ComponentType<{ className?: string }>
> = {
  text: TypeIcon,
  number: HashIcon,
  date: CalendarIcon,
  select: ListChecksIcon,
}

export interface DataTableFilterMenuProps<TData extends RowData> {
  table: DataTableInstance<TData>
  knownOptions?: DataTableKnownFilterOptions
  /** Column ids that already have their own filter control, so the menu leaves them out. */
  excludeColumnIds?: readonly string[]
  /** Column whose editor should open, set by clicking a filter chip. */
  editingColumnId: string | null
  onEditingColumnIdChange: (columnId: string | null) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** A "Filter" button whose popover lists filterable columns, then shows the right control for one. */
export function DataTableFilterMenu<TData extends RowData>({
  table,
  knownOptions = {},
  excludeColumnIds = [],
  editingColumnId,
  onEditingColumnIdChange,
  open,
  onOpenChange,
}: DataTableFilterMenuProps<TData>) {
  const filterable = table
    .getAllLeafColumns()
    .filter((column) => !excludeColumnIds.includes(column.id))
    .map((column) => ({
      column,
      variant: getColumnFilterVariant(column, knownOptions[column.id]),
    }))
    .filter(
      (
        item,
      ): item is {
        column: typeof item.column
        variant: DataTableFilterVariant
      } => item.variant !== undefined,
    )
  const activeCount = table.state.columnFilters.filter(
    (filter) => !excludeColumnIds.includes(filter.id),
  ).length
  const editing = filterable.find((item) => item.column.id === editingColumnId)

  if (filterable.length === 0) return null

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) onEditingColumnIdChange(null)
      }}
    >
      <PopoverTrigger render={<Button type="button" variant="outline" />}>
        <ListFilterIcon data-icon="inline-start" />
        Filter
        {activeCount > 0 ? (
          <Badge
            variant="secondary"
            className="ml-0.5 rounded-sm px-1 font-mono"
          >
            {activeCount}
          </Badge>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-2 p-1.5">
        {editing ? (
          <>
            <div className="flex items-center justify-between gap-2 px-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onEditingColumnIdChange(null)}
              >
                <ArrowLeftIcon data-icon="inline-start" />
                {columnLabel(editing.column)}
              </Button>
              {editing.column.getIsFiltered() ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground"
                  onClick={() => {
                    editing.column.setFilterValue(undefined)
                    onEditingColumnIdChange(null)
                  }}
                >
                  Remove
                </Button>
              ) : null}
            </div>
            <FilterEditor
              column={editing.column}
              variant={editing.variant}
              options={
                editing.variant === 'select'
                  ? getColumnSelectOptions(
                      editing.column,
                      knownOptions[editing.column.id],
                    )
                  : []
              }
            />
          </>
        ) : (
          <Command className="p-0">
            <CommandInput placeholder="Filter by…" />
            <CommandList>
              <CommandEmpty>No filterable columns.</CommandEmpty>
              <CommandGroup>
                {filterable.map(({ column, variant }) => {
                  const Icon = VARIANT_ICONS[variant]
                  return (
                    <CommandItem
                      key={column.id}
                      value={`${columnLabel(column)} ${column.id}`}
                      className="[&>svg:last-child]:hidden"
                      onSelect={() => onEditingColumnIdChange(column.id)}
                    >
                      <Icon className="text-muted-foreground" />
                      <span className="truncate">{columnLabel(column)}</span>
                      {column.getIsFiltered() ? (
                        <span className="ml-auto size-1.5 rounded-full bg-primary" />
                      ) : null}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  )
}
