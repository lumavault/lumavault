import type { RowData } from '@tanstack/react-table'
import { Button } from '#components/ui/button'
import { cn } from '#lib/utils'
import { XIcon } from 'lucide-react'

import { columnLabel } from './column-label'
import type { DataTableInstance } from './features'
import {
  describeFilterValue,
  getColumnSelectOptions,
  type DataTableKnownFilterOptions,
} from './filters'

export interface DataTableFilterChipsProps<TData extends RowData> {
  table: DataTableInstance<TData>
  knownOptions?: DataTableKnownFilterOptions
  /** Column ids whose filters already have their own control, so they get no chip. */
  excludeColumnIds?: readonly string[]
  /** Shows the search text as a chip too. */
  includeGlobalFilter?: boolean
  onEdit?: (columnId: string) => void
  className?: string
}

/** Removable chips for active filters, plus a button that clears them all. */
export function DataTableFilterChips<TData extends RowData>({
  table,
  knownOptions = {},
  excludeColumnIds = [],
  includeGlobalFilter = false,
  onEdit,
  className,
}: DataTableFilterChipsProps<TData>) {
  const globalFilter = table.state.globalFilter as unknown
  const showGlobal =
    includeGlobalFilter &&
    typeof globalFilter === 'string' &&
    globalFilter !== ''
  const filters = table.state.columnFilters.filter(
    (filter) => !excludeColumnIds.includes(filter.id),
  )

  if (filters.length === 0 && !showGlobal) return null

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {showGlobal ? (
        <FilterChip
          label="Search"
          description={`“${globalFilter}”`}
          onRemove={() => table.setGlobalFilter('')}
        />
      ) : null}
      {filters.map((filter) => {
        const column = table.getColumn(filter.id)
        if (!column) return null
        const options = getColumnSelectOptions(column, knownOptions[filter.id])
        return (
          <FilterChip
            key={filter.id}
            label={columnLabel(column)}
            description={describeFilterValue(
              filter.value,
              options,
              column.columnDef.meta?.filterUnit,
            )}
            onEdit={onEdit ? () => onEdit(filter.id) : undefined}
            onRemove={() => column.setFilterValue(undefined)}
          />
        )
      })}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="text-muted-foreground"
        onClick={() => {
          table.resetColumnFilters(true)
          if (includeGlobalFilter) table.setGlobalFilter('')
        }}
      >
        Clear filters
      </Button>
    </div>
  )
}

function FilterChip({
  label,
  description,
  onEdit,
  onRemove,
}: {
  label: string
  description: string
  onEdit?: () => void
  onRemove: () => void
}) {
  return (
    <span className="inline-flex h-6 items-center overflow-hidden rounded-md border border-primary/25 bg-primary/5 text-[0.6875rem] text-foreground">
      <button
        type="button"
        className="flex h-full items-center gap-1 px-2 outline-none hover:bg-primary/10 focus-visible:bg-primary/10 disabled:cursor-default disabled:hover:bg-transparent"
        onClick={onEdit}
        disabled={!onEdit}
      >
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">{description}</span>
      </button>
      <button
        type="button"
        aria-label={`Remove ${label} filter`}
        className="flex h-full items-center border-l border-primary/20 px-1.5 text-muted-foreground outline-none hover:bg-primary/10 hover:text-foreground focus-visible:bg-primary/10"
        onClick={onRemove}
      >
        <XIcon className="size-3" />
      </button>
    </span>
  )
}
