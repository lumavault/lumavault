import * as React from 'react'
import {
  useTable,
  type ColumnFiltersState,
  type ColumnVisibilityState,
  type OnChangeFn,
  type PaginationState,
  type RowData,
  type RowSelectionState,
  type SortingState,
  type Updater,
} from '@tanstack/react-table'
import {
  CursorPagination,
  type CursorPaginationProps,
} from '#components/ui/custom/cursor-pagination'
import { Input } from '#components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table'
import { cn } from '#lib/utils'

import { DataTableViewOptions } from './column-toggle'
import {
  DataTableFacetedFilter,
  type DataTableFacetedFilterOption,
} from './faceted-filter'
import { dataTableFeatures, type DataTableColumnDef } from './features'
import { DataTablePagination } from './pagination'
import { createDataTableSelectColumn } from './select-column'
import {
  DataTableServerSearch,
  type DataTableServerSearchProps,
} from './server-search'

export interface DataTableFilterInformation {
  columnId: string
  inputPlaceholder: string
  selectPlaceholder?: string
}

export interface DataTableFacetedFilterInformation {
  columnId: string
  title: string
  options: readonly DataTableFacetedFilterOption[]
}

export interface DataTableActiveRowInformation<TData> {
  activeRow: TData | undefined
  setActiveRow: (updater: Updater<TData | undefined>) => void
  activeRowCard: React.ReactNode
}

export interface DataTablePaginationOptions {
  singular?: string
  plural?: string
  pageSize?: number
  pageSizeOptions?: readonly number[]
}

export interface DataTableProps<TData extends RowData> {
  columns: ReadonlyArray<DataTableColumnDef<TData, any>>
  data: readonly TData[]
  getRowId?: (originalRow: TData, index: number) => string
  defaultSortingState?: SortingState
  initialColumnVisibility?: ColumnVisibilityState
  filterInformation?: readonly DataTableFilterInformation[]
  serverSearch?: DataTableServerSearchProps
  facetedFilterInformation?:
    | DataTableFacetedFilterInformation
    | readonly DataTableFacetedFilterInformation[]
  showVisibilityControls?: boolean
  toolbarStart?: React.ReactNode
  actionButton?: React.ReactNode
  enableRowSelection?: boolean
  rowSelection?: RowSelectionState
  onRowSelectionChange?: OnChangeFn<RowSelectionState>
  activeRowInformation?: DataTableActiveRowInformation<TData>
  pagination?: boolean | DataTablePaginationOptions
  cursorPagination?: CursorPaginationProps
  bordered?: boolean
  emptyState?: React.ReactNode
  emptyMessage?: React.ReactNode
  className?: string
}

function defaultFilterLabel(filter: DataTableFilterInformation): string {
  if (filter.selectPlaceholder) return filter.selectPlaceholder
  const stripped = filter.inputPlaceholder.split(' ').slice(1).join(' ').trim()
  return stripped || filter.inputPlaceholder
}

export function DataTable<TData extends RowData>({
  columns,
  data,
  getRowId,
  defaultSortingState,
  initialColumnVisibility,
  filterInformation,
  serverSearch,
  facetedFilterInformation,
  showVisibilityControls = false,
  toolbarStart,
  actionButton,
  enableRowSelection = false,
  rowSelection: controlledRowSelection,
  onRowSelectionChange: controlledOnRowSelectionChange,
  activeRowInformation,
  pagination = false,
  cursorPagination,
  bordered = true,
  emptyState,
  emptyMessage = 'No results.',
  className,
}: DataTableProps<TData>) {
  const clientPagination = React.useMemo(
    () =>
      pagination ? (typeof pagination === 'object' ? pagination : {}) : null,
    [pagination],
  )

  const [sorting, setSorting] = React.useState<SortingState>(
    () => defaultSortingState ?? [],
  )
  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
    [],
  )
  const [columnVisibility, setColumnVisibility] =
    React.useState<ColumnVisibilityState>(() => initialColumnVisibility ?? {})
  const [internalRowSelection, setInternalRowSelection] =
    React.useState<RowSelectionState>({})
  const [paginationState, setPaginationState] = React.useState<PaginationState>(
    () => ({
      pageIndex: 0,
      pageSize: clientPagination?.pageSize ?? 10,
    }),
  )
  const [selectedFilterId, setSelectedFilterId] = React.useState<
    string | undefined
  >(() => filterInformation?.[0]?.columnId)

  const currentFilter = React.useMemo(() => {
    if (!filterInformation?.length) return undefined
    return (
      filterInformation.find((item) => item.columnId === selectedFilterId) ??
      filterInformation[0]
    )
  }, [filterInformation, selectedFilterId])

  const facetedFilters = React.useMemo(() => {
    if (!facetedFilterInformation) return []
    return Array.isArray(facetedFilterInformation)
      ? facetedFilterInformation
      : [facetedFilterInformation]
  }, [facetedFilterInformation])

  const rowSelection = controlledRowSelection ?? internalRowSelection
  const onRowSelectionChange =
    controlledOnRowSelectionChange ?? setInternalRowSelection

  const tableColumns = React.useMemo(
    () =>
      enableRowSelection
        ? [createDataTableSelectColumn<TData>(), ...columns]
        : columns,
    [enableRowSelection, columns],
  )

  const table = useTable({
    features: dataTableFeatures,
    data: data as TData[],
    columns: tableColumns as ReadonlyArray<DataTableColumnDef<TData, unknown>>,
    getRowId,
    manualPagination: clientPagination === null,
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange,
    onPaginationChange: setPaginationState,
    state: {
      sorting,
      columnFilters,
      columnVisibility,
      rowSelection,
      pagination: paginationState,
    },
  })

  const setActiveRow = activeRowInformation?.setActiveRow
  const hasActiveRow = activeRowInformation?.activeRow !== undefined
  const firstOriginalRow = table.getRowModel().rows[0]?.original

  React.useEffect(() => {
    if (setActiveRow && !hasActiveRow && firstOriginalRow !== undefined) {
      setActiveRow(firstOriginalRow)
    }
  }, [setActiveRow, hasActiveRow, firstOriginalRow])

  const filterSelectItems = React.useMemo(
    () =>
      (filterInformation ?? []).map((item) => ({
        value: item.columnId,
        label: defaultFilterLabel(item),
      })),
    [filterInformation],
  )

  const hasToolbarStart =
    Boolean(toolbarStart) ||
    Boolean(serverSearch) ||
    Boolean(filterInformation?.length)
  const hasToolbarEnd =
    facetedFilters.length > 0 || showVisibilityControls || Boolean(actionButton)
  const hasToolbar = hasToolbarStart || hasToolbarEnd

  const rows = table.getRowModel().rows
  const selectedCount = enableRowSelection
    ? Object.keys(rowSelection).length
    : 0
  const showCustomEmpty = data.length === 0 && Boolean(emptyState)
  const visibleColumnCount = Math.max(table.getVisibleLeafColumns().length, 1)

  const tableContent = (
    <div
      className={cn(
        'flex flex-col gap-3',
        activeRowInformation && 'h-fit lg:col-span-2',
      )}
    >
      {hasToolbar ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            {toolbarStart}
            {serverSearch ? (
              <DataTableServerSearch key={serverSearch.query} {...serverSearch} />
            ) : null}
            {filterInformation && filterInformation.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {filterInformation.length > 1 && currentFilter ? (
                  <Select
                    items={filterSelectItems}
                    value={currentFilter.columnId}
                    onValueChange={(nextId) => {
                      if (!nextId) return
                      if (currentFilter.columnId !== nextId) {
                        table
                          .getColumn(currentFilter.columnId)
                          ?.setFilterValue(undefined)
                      }
                      setSelectedFilterId(nextId)
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-36"
                      aria-label="Filter column"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {filterSelectItems.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : null}
                {currentFilter ? (
                  <Input
                    placeholder={currentFilter.inputPlaceholder}
                    aria-label={currentFilter.inputPlaceholder}
                    value={
                      (table
                        .getColumn(currentFilter.columnId)
                        ?.getFilterValue() as string | undefined) ?? ''
                    }
                    onChange={(event) =>
                      table
                        .getColumn(currentFilter.columnId)
                        ?.setFilterValue(event.target.value)
                    }
                    className="w-full max-w-xs sm:w-64"
                  />
                ) : null}
              </div>
            ) : null}
          </div>

          {hasToolbarEnd ? (
            <div className="flex flex-wrap items-center gap-2">
              {facetedFilters.map((filter) => (
                <DataTableFacetedFilter
                  key={filter.columnId}
                  column={table.getColumn(filter.columnId)}
                  title={filter.title}
                  options={filter.options}
                />
              ))}
              {showVisibilityControls ? (
                <DataTableViewOptions table={table} />
              ) : null}
              {actionButton}
            </div>
          ) : null}
        </div>
      ) : null}

      {showCustomEmpty ? (
        emptyState
      ) : (
        <div className={cn(bordered && 'overflow-hidden rounded-md border')}>
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHead
                      key={header.id}
                      className={header.column.columnDef.meta?.headerClassName}
                    >
                      {header.isPlaceholder ? null : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {rows.length > 0 ? (
                rows.map((row) => {
                  const isActive =
                    activeRowInformation &&
                    activeRowInformation.activeRow === row.original

                  return (
                    <TableRow
                      key={row.id}
                      data-state={row.getIsSelected() ? 'selected' : undefined}
                      className={cn(
                        isActive && 'bg-muted',
                        activeRowInformation && 'cursor-pointer',
                      )}
                      onClick={
                        activeRowInformation
                          ? () =>
                              activeRowInformation.setActiveRow(row.original)
                          : undefined
                      }
                    >
                      {row.getVisibleCells().map((cell) => (
                        <TableCell
                          key={cell.id}
                          className={cell.column.columnDef.meta?.cellClassName}
                        >
                          <table.FlexRender cell={cell} />
                        </TableCell>
                      ))}
                    </TableRow>
                  )
                })
              ) : (
                <TableRow>
                  <TableCell
                    colSpan={visibleColumnCount}
                    className="h-24 text-center text-muted-foreground"
                  >
                    {emptyMessage}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {selectedCount > 0 ? (
        <p className="px-1 text-xs text-muted-foreground" aria-live="polite">
          {selectedCount} selected
        </p>
      ) : null}

      {clientPagination !== null && !showCustomEmpty ? (
        <DataTablePagination
          table={table}
          singular={clientPagination.singular}
          plural={clientPagination.plural}
          pageSizeOptions={clientPagination.pageSizeOptions}
        />
      ) : null}

      {cursorPagination ? <CursorPagination {...cursorPagination} /> : null}
    </div>
  )

  if (!activeRowInformation) {
    return <div className={cn('w-full', className)}>{tableContent}</div>
  }

  return (
    <div
      className={cn('grid w-full grid-cols-1 gap-4 lg:grid-cols-3', className)}
    >
      {tableContent}
      <div className="w-full lg:col-span-1">
        {activeRowInformation.activeRowCard}
      </div>
    </div>
  )
}
