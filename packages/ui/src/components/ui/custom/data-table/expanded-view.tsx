import * as React from 'react'
import type { RowData } from '@tanstack/react-table'
import { Badge } from '#components/ui/badge'
import { Button } from '#components/ui/button'
import {
  CursorPagination,
  type CursorPaginationProps,
} from '#components/ui/custom/cursor-pagination'
import { ShortcutKeys } from '#components/ui/custom/shortcut-keys'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '#components/ui/input-group'
import { Kbd } from '#components/ui/kbd'
import { useShortcutAction, useShortcutScope } from '#shortcuts'
import { Minimize2Icon, SearchIcon, Table2Icon } from 'lucide-react'
import { createPortal } from 'react-dom'

import { columnLabel } from './column-label'
import { DataTableColumnLayout } from './column-layout'
import { DataTableDensityToggle, useDataTableDensity } from './density'
import { DataTableFacetedFilter } from './faceted-filter'
import type { DataTableInstance, DataTableRow } from './features'
import { DataTableFilterChips } from './filter-chips'
import { DataTableFilterMenu } from './filter-menu'
import {
  getColumnFilterVariant,
  getColumnSelectOptions,
  type DataTableKnownFilterOptions,
} from './filters'
import { DataTableGrid } from './grid'
import { lockPageBehind } from './modal-background'
import { hasDataTableSelectColumn } from './select-column'
import {
  DataTableServerSearch,
  type DataTableServerSearchProps,
} from './server-search'

const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

export interface DataTableExpandedViewProps<TData extends RowData> {
  table: DataTableInstance<TData>
  title: string
  onClose: () => void
  emptyMessage: React.ReactNode
  rowNoun: { singular: string; plural: string }
  knownOptions?: DataTableKnownFilterOptions
  serverSearch?: DataTableServerSearchProps
  cursorPagination?: CursorPaginationProps
  actionButton?: React.ReactNode
  /** Enter on the highlighted row calls this; otherwise focus moves to the row's first control other than its checkbox. */
  onRowOpen?: (row: TData) => void
  /** Gets focus on close when the element focused at open is gone, such as a maximize button that unmounted. */
  returnFocusRef?: React.RefObject<HTMLElement | null>
}

function findRowElement(
  scope: HTMLElement | null,
  rowId: string,
): HTMLElement | undefined {
  if (!scope) return undefined
  return [...scope.querySelectorAll<HTMLElement>('[data-row-id]')].find(
    (element) => element.dataset.rowId === rowId,
  )
}

function useModalBackground(
  container: HTMLElement | null,
  initialFocus: React.RefObject<HTMLElement | null>,
  returnFocusRef?: React.RefObject<HTMLElement | null>,
) {
  // Read while rendering, before this commit can unmount the control that opened the view.
  const [opener] = React.useState(() =>
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== document.body
      ? document.activeElement
      : null,
  )

  React.useEffect(() => {
    if (!container) return
    const unlock = lockPageBehind(container)
    initialFocus.current?.focus({ preventScroll: true })
    return () => {
      unlock()
      // Runs after the page is interactive again, so the focus call can land.
      const target = opener?.isConnected ? opener : returnFocusRef?.current
      target?.focus({ preventScroll: true })
    }
  }, [container, initialFocus, opener, returnFocusRef])
}

/** The full-screen view of a data table with search, filters, layout controls and row keys. */
export function DataTableExpandedView<TData extends RowData>({
  table,
  title,
  onClose,
  emptyMessage,
  rowNoun,
  knownOptions,
  serverSearch,
  cursorPagination,
  actionButton,
  onRowOpen,
  returnFocusRef,
}: DataTableExpandedViewProps<TData>) {
  const [container] = React.useState(() => {
    const element = document.createElement('div')
    element.dataset.slot = 'data-table-expanded-portal'
    return element
  })
  const rootRef = React.useRef<HTMLDivElement>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const titleId = React.useId()
  const scope = `data-table.${titleId}`
  const [density, setDensity] = useDataTableDensity()
  const [freezeFirstColumn, setFreezeFirstColumn] = React.useState(false)
  const [cursorRowId, setCursorRowId] = React.useState<string | null>(null)
  const [filterMenuOpen, setFilterMenuOpen] = React.useState(false)
  const [editingColumnId, setEditingColumnId] = React.useState<string | null>(
    null,
  )
  const [mounted, setMounted] = React.useState<HTMLElement | null>(null)

  React.useLayoutEffect(() => {
    document.body.appendChild(container)
    setMounted(container)
    return () => {
      container.remove()
    }
  }, [container])

  useModalBackground(mounted, rootRef, returnFocusRef)

  const rows = table.getRowModel().rows
  const totalCount = table.getCoreRowModel().rows.length
  const selectedCount = Object.keys(table.state.rowSelection ?? {}).length
  const canSelect = hasDataTableSelectColumn(table)
  // Columns with a fixed set of values get their own faceted button instead of a menu entry and chip.
  const facetColumns = table
    .getAllLeafColumns()
    .filter(
      (column) =>
        getColumnFilterVariant(column, knownOptions?.[column.id]) === 'select',
    )
  const facetColumnIds = facetColumns.map((column) => column.id)
  const cursorIndex = rows.findIndex((row) => row.id === cursorRowId)
  const cursorRow: DataTableRow<TData> | undefined = rows[cursorIndex]
  const isPartial = Boolean(cursorPagination || serverSearch)
  const noun = totalCount === 1 ? rowNoun.singular : rowNoun.plural

  React.useEffect(() => {
    if (cursorRowId === null) return
    const element = findRowElement(scrollRef.current, cursorRowId)
    element?.scrollIntoView?.({ block: 'nearest' })
    // Enter on a control still focused in another row would click that row's control.
    const focusedRow = document.activeElement?.closest('[data-row-id]')
    if (focusedRow && focusedRow !== element) {
      rootRef.current?.focus({ preventScroll: true })
    }
  }, [cursorRowId])

  const handleRowClick = React.useCallback(
    (row: DataTableRow<TData>) => setCursorRowId(row.id),
    [],
  )

  function moveCursor(offset: 1 | -1) {
    if (rows.length === 0) return
    // Functional update so several key presses between renders all count.
    setCursorRowId((current) => {
      const index = rows.findIndex((row) => row.id === current)
      const start = index === -1 ? (offset === 1 ? -1 : rows.length) : index
      const next = Math.min(Math.max(start + offset, 0), rows.length - 1)
      return rows[next]?.id ?? null
    })
  }

  function openCursorRow() {
    if (!cursorRow) return
    if (onRowOpen) {
      onRowOpen(cursorRow.original)
      return
    }
    const element = findRowElement(scrollRef.current, cursorRow.id)
    const cells = element ? element.querySelectorAll('td') : []
    for (const cell of cells) {
      const target = cell.querySelector<HTMLElement>(FOCUSABLE)
      if (target && !target.closest('[role="checkbox"]')) {
        target.focus()
        return
      }
    }
  }

  function handleEscape() {
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== rootRef.current &&
      rootRef.current?.contains(active) &&
      active.matches('input, textarea, select')
    ) {
      active.blur()
      rootRef.current.focus({ preventScroll: true })
      return
    }
    onClose()
  }

  const group = 'Table view'
  // Page keys behind the view stay quiet while it is open.
  useShortcutScope(scope)
  useShortcutAction({
    id: 'data-table.expanded.close',
    label: 'Close table view',
    group,
    scope,
    keys: 'escape',
    allowInInputs: true,
    hidden: true,
    run: handleEscape,
  })
  useShortcutAction({
    id: 'data-table.expanded.search',
    label: 'Search rows',
    group,
    scope,
    keys: '/',
    hidden: true,
    run: () => searchRef.current?.focus(),
  })
  useShortcutAction({
    id: 'data-table.expanded.filter',
    label: 'Add a filter',
    group,
    scope,
    keys: 'shift+f',
    hidden: true,
    run: () => {
      setEditingColumnId(null)
      setFilterMenuOpen(true)
    },
  })
  useShortcutAction({
    id: 'data-table.expanded.next',
    label: 'Next row',
    group,
    scope,
    keys: 'j',
    hidden: true,
    repeat: true,
    run: () => moveCursor(1),
  })
  useShortcutAction({
    id: 'data-table.expanded.next-arrow',
    label: 'Next row',
    group,
    scope,
    keys: 'arrowdown',
    hidden: true,
    repeat: true,
    run: () => moveCursor(1),
  })
  useShortcutAction({
    id: 'data-table.expanded.previous',
    label: 'Previous row',
    group,
    scope,
    keys: 'k',
    hidden: true,
    repeat: true,
    run: () => moveCursor(-1),
  })
  useShortcutAction({
    id: 'data-table.expanded.previous-arrow',
    label: 'Previous row',
    group,
    scope,
    keys: 'arrowup',
    hidden: true,
    repeat: true,
    run: () => moveCursor(-1),
  })
  useShortcutAction(
    canSelect && {
      id: 'data-table.expanded.select',
      label: 'Select highlighted row',
      group,
      scope,
      keys: 'x',
      hidden: true,
      run: () => cursorRow?.toggleSelected(),
    },
  )
  useShortcutAction({
    id: 'data-table.expanded.open',
    label: 'Open highlighted row',
    group,
    scope,
    keys: 'enter',
    hidden: true,
    run: openCursorRow,
  })

  if (!mounted) return null

  return createPortal(
    // Phones get the whole screen; larger screens get a 90% panel over a dimmed page.
    <div
      data-slot="data-table-expanded-backdrop"
      className="fixed inset-0 z-40 flex items-center justify-center animate-in fade-in-0 duration-150 sm:bg-black/40"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={rootRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-shortcut-scope=""
        data-slot="data-table-expanded"
        className="flex size-full flex-col overflow-hidden bg-background text-xs outline-none animate-in zoom-in-[0.985] duration-150 sm:h-[90vh] sm:w-[90vw] sm:rounded-xl sm:border sm:shadow-2xl"
      >
        <header className="relative flex items-center gap-3 border-b px-4 py-3 md:px-6">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
            <Table2Icon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-2">
              <h2 id={titleId} className="truncate text-sm font-semibold">
                {title}
              </h2>
              <Badge variant="secondary" className="font-mono tabular-nums">
                {totalCount}
              </Badge>
            </div>
            <p className="truncate text-muted-foreground">
              {rows.length === totalCount
                ? `${totalCount} ${noun}`
                : `${rows.length} of ${totalCount} ${noun} match`}
              {isPartial
                ? ' · column filters apply to the rows loaded on this page'
                : ''}
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            <Minimize2Icon data-icon="inline-start" />
            Close
            <Kbd aria-hidden className="ml-1">
              Esc
            </Kbd>
          </Button>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 md:px-6">
          {serverSearch ? (
            // The page's own / key is quiet while the view is open, so this view's / focuses the box.
            <DataTableServerSearch
              {...serverSearch}
              shortcut={undefined}
              inputRef={searchRef}
            />
          ) : isPartial ? null : (
            // Searching only the loaded page of a server-paged table would miss rows, so those tables get no box.
            <InputGroup className="h-7 w-full sm:w-64">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchRef}
                type="text"
                aria-label={`Search ${title}`}
                placeholder="Search rows…"
                value={(table.state.globalFilter as string | undefined) ?? ''}
                onChange={(event) => table.setGlobalFilter(event.target.value)}
              />
              <InputGroupAddon align="inline-end">
                <Kbd aria-hidden>/</Kbd>
              </InputGroupAddon>
            </InputGroup>
          )}
          {facetColumns.map((column) => (
            <DataTableFacetedFilter
              key={column.id}
              column={column}
              title={columnLabel(column)}
              options={getColumnSelectOptions(
                column,
                knownOptions?.[column.id],
              )}
              size="default"
            />
          ))}
          <DataTableFilterMenu
            table={table}
            knownOptions={knownOptions}
            excludeColumnIds={facetColumnIds}
            open={filterMenuOpen}
            onOpenChange={setFilterMenuOpen}
            editingColumnId={editingColumnId}
            onEditingColumnIdChange={setEditingColumnId}
          />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <DataTableDensityToggle
              value={density}
              onValueChange={setDensity}
            />
            <DataTableColumnLayout
              table={table}
              freezeFirstColumn={freezeFirstColumn}
              onFreezeFirstColumnChange={setFreezeFirstColumn}
            />
            {actionButton}
          </div>
        </div>

        <DataTableFilterChips
          table={table}
          knownOptions={knownOptions}
          excludeColumnIds={facetColumnIds}
          className="border-b px-4 py-2 md:px-6"
          onEdit={(columnId) => {
            setEditingColumnId(columnId)
            setFilterMenuOpen(true)
          }}
        />

        {/* The scroll padding keeps rows that scroll in from the top out from under the sticky header. */}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 scroll-pt-11 overflow-auto"
        >
          <DataTableGrid
            table={table}
            rows={rows}
            emptyMessage={
              totalCount > 0 ? 'No rows match these filters.' : emptyMessage
            }
            density={density}
            stickyHeader
            freezeFirstColumn={freezeFirstColumn}
            cursorRowId={cursorRowId}
            onRowClick={handleRowClick}
            containerClassName="overflow-visible [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4 md:[&_td:first-child]:pl-6 md:[&_td:last-child]:pr-6 md:[&_th:first-child]:pl-6 md:[&_th:last-child]:pr-6"
          />
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t bg-muted/30 px-4 py-2 text-muted-foreground md:px-6">
          <span className="tabular-nums">
            {rows.length} shown
            {selectedCount > 0 ? ` · ${selectedCount} selected` : ''}
          </span>
          <span className="hidden items-center gap-3 lg:flex">
            <span className="flex items-center gap-1">
              <ShortcutKeys keys="j" />
              <ShortcutKeys keys="k" />
              move
            </span>
            {canSelect ? (
              <span className="flex items-center gap-1">
                <ShortcutKeys keys="x" />
                select
              </span>
            ) : null}
            <span className="flex items-center gap-1">
              <ShortcutKeys keys="enter" />
              open
            </span>
            <span className="flex items-center gap-1">
              <ShortcutKeys keys="shift+f" />
              filter
            </span>
          </span>
          {cursorPagination ? <CursorPagination {...cursorPagination} /> : null}
        </footer>
      </div>
    </div>,
    mounted,
  )
}
