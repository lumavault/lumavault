import * as React from 'react'
import {
  useTable,
  type ColumnFiltersState,
  type ColumnOrderState,
  type ColumnVisibilityState,
  type OnChangeFn,
  type PaginationState,
  type RowData,
  type RowSelectionState,
  type SortingState,
  type Updater,
} from '@tanstack/react-table'
import { Button } from '#components/ui/button'
import {
  CursorPagination,
  type CursorPaginationProps,
} from '#components/ui/custom/cursor-pagination'
import { ShortcutKeys } from '#components/ui/custom/shortcut-keys'
import { Input } from '#components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/ui/tooltip'
import { cn } from '#lib/utils'
import { useShortcutAction } from '#shortcuts'
import { Maximize2Icon } from 'lucide-react'

import { DataTableViewOptions } from './column-toggle'
import { EXPANDED_PAGE_SIZE } from './constants'
import { DataTableExpandedView } from './expanded-view'
import {
  DataTableFacetedFilter,
  type DataTableFacetedFilterOption,
} from './faceted-filter'
import {
  dataTableFeatures,
  type DataTableColumn,
  type DataTableColumnDef,
} from './features'
import { DataTableFilterChips } from './filter-chips'
import { getColumnCanSearch, type DataTableKnownFilterOptions } from './filters'
import { DataTableGrid } from './grid'
import { DataTablePagination } from './pagination'
import { usePrimaryDataTable } from './primary-table'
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
  /** Names the table in the maximized view and the command palette, such as "Households". */
  title?: string
  /** Words for one row and many rows in counts. Defaults to the pagination words, then row and rows. */
  rowNoun?: { singular: string; plural: string }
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
  /** Adds the maximize button and the full-screen view. Defaults to true. */
  expandable?: boolean
  /** Enter on the highlighted row in the maximized view calls this. */
  onRowOpen?: (row: TData) => void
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
  title = 'Table',
  rowNoun,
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
  expandable = true,
  onRowOpen,
  className,
}: DataTableProps<TData>) {
  const clientPagination = React.useMemo(
    () =>
      pagination ? (typeof pagination === 'object' ? pagination : {}) : null,
    [pagination],
  )
  const noun = rowNoun ?? {
    singular: clientPagination?.singular ?? 'row',
    plural: clientPagination?.plural ?? 'rows',
  }

  const [sorting, setSorting] = React.useState<SortingState>(
    () => defaultSortingState ?? [],
  )
  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
    [],
  )
  const [globalFilter, setGlobalFilter] = React.useState('')
  const [columnOrder, setColumnOrder] = React.useState<ColumnOrderState>([])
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
  const [expanded, setExpanded] = React.useState(false)
  // Height of the inline table at open, kept by the placeholder so the page does not shrink and lose its scroll spot.
  const [placeholderHeight, setPlaceholderHeight] = React.useState<number>()
  const savedPagination = React.useRef<PaginationState | null>(null)
  const rootRef = React.useRef<HTMLDivElement>(null)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const maximizeRef = React.useRef<HTMLButtonElement>(null)
  const tableId = React.useId()
  const canMaximize = expandable && data.length > 0
  const isPrimary = usePrimaryDataTable(tableId, rootRef, canMaximize)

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

  const knownOptions = React.useMemo<DataTableKnownFilterOptions>(
    () =>
      Object.fromEntries(
        facetedFilters.map((filter) => [filter.columnId, filter.options]),
      ),
    [facetedFilters],
  )
  const inlineFilterColumnIds = React.useMemo(
    () => [
      ...(filterInformation ?? []).map((filter) => filter.columnId),
      ...facetedFilters.map((filter) => filter.columnId),
    ],
    [filterInformation, facetedFilters],
  )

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
    defaultColumn: { filterFn: 'dataTable' },
    globalFilterFn: 'dataTable',
    // TanStack types this option for any feature set; these columns always use DataTableFeatures.
    getColumnCanGlobalFilter: (column) =>
      getColumnCanSearch(column as unknown as DataTableColumn<TData, unknown>),
    getRowId,
    manualPagination: clientPagination === null,
    initialState: { columnVisibility: initialColumnVisibility ?? {} },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    onColumnOrderChange: setColumnOrder,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange,
    onPaginationChange: setPaginationState,
    state: {
      sorting,
      columnFilters,
      globalFilter,
      columnOrder,
      columnVisibility,
      rowSelection,
      pagination: paginationState,
    },
  })

  const openExpanded = React.useCallback(() => {
    if (clientPagination !== null) {
      // Show every loaded row while maximized, then go back to the inline page.
      savedPagination.current = paginationState
      setPaginationState({ pageIndex: 0, pageSize: EXPANDED_PAGE_SIZE })
    }
    setPlaceholderHeight(contentRef.current?.offsetHeight)
    setExpanded(true)
  }, [clientPagination, paginationState])

  const closeExpanded = React.useCallback(() => {
    const saved = savedPagination.current
    savedPagination.current = null
    if (saved) setPaginationState({ ...saved, pageIndex: 0 })
    setExpanded(false)
  }, [])

  useShortcutAction(
    canMaximize && {
      id: `data-table.${tableId}.maximize`,
      label: `Maximize ${title}`,
      group: 'Tables',
      keys: isPrimary ? 'f' : undefined,
      keywords: ['table', 'expand', 'full screen', 'filter'],
      icon: Maximize2Icon,
      enabled: !expanded,
      run: openExpanded,
    },
  )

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
  const rows = table.getRowModel().rows
  const totalCount = table.getCoreRowModel().rows.length
  const filteredCount = table.getFilteredRowModel().rows.length
  const selectedCount = enableRowSelection
    ? Object.keys(rowSelection).length
    : 0
  const showCustomEmpty = data.length === 0 && Boolean(emptyState)
  const canExpand = expandable && !showCustomEmpty

  const hasToolbarEnd =
    facetedFilters.length > 0 ||
    showVisibilityControls ||
    Boolean(actionButton) ||
    canExpand
  const hasToolbar = hasToolbarStart || hasToolbarEnd

  const maximizeButton = canExpand ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={maximizeRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Maximize ${title}`}
            className="text-muted-foreground hover:text-foreground"
            onClick={openExpanded}
          />
        }
      >
        <Maximize2Icon />
      </TooltipTrigger>
      <TooltipContent>
        Maximize
        {isPrimary ? <ShortcutKeys keys="f" /> : null}
      </TooltipContent>
    </Tooltip>
  ) : null

  const tableContent = expanded ? (
    <div
      style={{ minHeight: placeholderHeight }}
      className={cn(
        'flex h-24 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground',
        activeRowInformation && 'lg:col-span-2',
      )}
    >
      Open in full view
    </div>
  ) : (
    <div
      ref={contentRef}
      className={cn(
        'flex flex-col gap-3',
        activeRowInformation && 'h-fit lg:col-span-2',
      )}
    >
      {hasToolbar ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            {toolbarStart}
            {serverSearch ? <DataTableServerSearch {...serverSearch} /> : null}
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
            {!hasToolbarStart && canExpand && clientPagination === null ? (
              <span className="px-1 text-xs text-muted-foreground tabular-nums">
                {filteredCount === totalCount
                  ? `${totalCount} ${totalCount === 1 ? noun.singular : noun.plural}`
                  : `${filteredCount} of ${totalCount} ${noun.plural}`}
              </span>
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
              {maximizeButton}
            </div>
          ) : null}
        </div>
      ) : null}

      <DataTableFilterChips
        table={table}
        knownOptions={knownOptions}
        excludeColumnIds={inlineFilterColumnIds}
        includeGlobalFilter
      />

      {showCustomEmpty ? (
        emptyState
      ) : (
        <div className={cn(bordered && 'overflow-hidden rounded-md border')}>
          <DataTableGrid
            table={table}
            rows={rows}
            emptyMessage={emptyMessage}
            isRowActive={
              activeRowInformation
                ? (row) => activeRowInformation.activeRow === row.original
                : undefined
            }
            onRowClick={
              activeRowInformation
                ? (row) => activeRowInformation.setActiveRow(row.original)
                : undefined
            }
          />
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

  const expandedView = expanded ? (
    <DataTableExpandedView
      table={table}
      title={title}
      onClose={closeExpanded}
      emptyMessage={emptyMessage}
      rowNoun={noun}
      knownOptions={knownOptions}
      serverSearch={serverSearch}
      cursorPagination={cursorPagination}
      actionButton={actionButton}
      onRowOpen={onRowOpen}
      returnFocusRef={maximizeRef}
    />
  ) : null

  if (!activeRowInformation) {
    return (
      <div
        ref={rootRef}
        data-slot="data-table"
        className={cn('w-full', className)}
      >
        {tableContent}
        {expandedView}
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      data-slot="data-table"
      className={cn('grid w-full grid-cols-1 gap-4 lg:grid-cols-3', className)}
    >
      {tableContent}
      <div className="w-full lg:col-span-1">
        {activeRowInformation.activeRowCard}
      </div>
      {expandedView}
    </div>
  )
}
