import * as React from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { Checkbox } from '#components/ui/checkbox'
import {
  DataTable,
  DataTableColumnHeader,
  type DataTableColumnDef,
  type RowSelectionState,
} from '#data-table'
import { describe, expect, it, vi } from 'vitest'

interface SampleRow {
  id: string
  name: string
  email: string
  status: 'active' | 'pending'
}

const SAMPLE_DATA: SampleRow[] = [
  { id: '1', name: 'Charlie', email: 'charlie@example.com', status: 'active' },
  { id: '2', name: 'Alice', email: 'alice@example.com', status: 'pending' },
  { id: '3', name: 'Bob', email: 'bob@example.com', status: 'active' },
]

const baseColumns: DataTableColumnDef<SampleRow>[] = [
  {
    accessorKey: 'name',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Name" hideable />
    ),
    meta: { label: 'Full Name' },
  },
  {
    accessorKey: 'email',
    header: 'Email',
  },
  {
    accessorKey: 'status',
    header: 'Status',
    filterFn: 'arrHas',
  },
]

describe('DataTable', () => {
  it('renders a minimal table without toolbar or pagination and does not truncate rows', () => {
    const manyRows: SampleRow[] = Array.from({ length: 15 }, (_, index) => ({
      id: String(index + 1),
      name: `User ${index + 1}`,
      email: `user${index + 1}@example.com`,
      status: 'active',
    }))

    render(<DataTable columns={baseColumns} data={manyRows} />)

    expect(screen.getByText('User 1')).toBeInTheDocument()
    expect(screen.getByText('User 15')).toBeInTheDocument()
    expect(screen.queryByText('Rows per page')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'View' }),
    ).not.toBeInTheDocument()
  })

  it('sorts and hides columns via DataTableColumnHeader', async () => {
    render(
      <DataTable
        columns={baseColumns}
        data={SAMPLE_DATA}
        showVisibilityControls
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Name' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Asc' }))

    const rowsAsc = screen.getAllByRole('row').slice(1)
    expect(within(rowsAsc[0]!).getByText('Alice')).toBeInTheDocument()
    expect(within(rowsAsc[2]!).getByText('Charlie')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Name' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Desc' }))

    const rowsDesc = screen.getAllByRole('row').slice(1)
    expect(within(rowsDesc[0]!).getByText('Charlie')).toBeInTheDocument()
    expect(within(rowsDesc[2]!).getByText('Alice')).toBeInTheDocument()

    // Hide the Name column from the header menu, then restore it from View.
    fireEvent.click(screen.getByRole('button', { name: 'Name' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide' }))
    expect(screen.queryByText('Alice')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    // Columns without a meta label use their text header, as in the full view's menus.
    expect(
      await screen.findByRole('menuitemcheckbox', { name: 'Email' }),
    ).toBeInTheDocument()
    fireEvent.click(
      await screen.findByRole('menuitemcheckbox', { name: 'Full Name' }),
    )
    expect(screen.getByText('Alice')).toBeInTheDocument()
  })

  it('supports single and multi-column text filtering and clears previous column filter on switch', async () => {
    render(
      <DataTable
        columns={baseColumns}
        data={SAMPLE_DATA}
        filterInformation={[
          {
            columnId: 'name',
            selectPlaceholder: 'Name',
            inputPlaceholder: 'Search by name',
          },
          {
            columnId: 'email',
            selectPlaceholder: 'Email',
            inputPlaceholder: 'Search by email',
          },
        ]}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText('Search by name'), {
      target: { value: 'alice' },
    })
    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.queryByText('Bob')).not.toBeInTheDocument()

    // Switching the active filter column clears the old column filter.
    fireEvent.click(screen.getByLabelText('Filter column'))
    const emailOption = await screen.findByRole('option', { name: 'Email' })
    fireEvent.pointerDown(emailOption)
    fireEvent.mouseDown(emailOption)
    fireEvent.pointerUp(emailOption)
    fireEvent.click(emailOption)

    expect(screen.getByText('Bob')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('Search by email'), {
      target: { value: 'bob@' },
    })
    expect(screen.getByText('Bob')).toBeInTheDocument()
    expect(screen.queryByText('Alice')).not.toBeInTheDocument()
  })

  it('supports faceted filtering with counts and clearing filters', async () => {
    render(
      <DataTable
        columns={baseColumns}
        data={SAMPLE_DATA}
        facetedFilterInformation={{
          columnId: 'status',
          title: 'Status',
          options: [
            { label: 'Active', value: 'active' },
            { label: 'Pending', value: 'pending' },
          ],
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Status' }))
    const pendingOption = await screen.findByText('Pending')
    fireEvent.click(pendingOption)

    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.queryByText('Bob')).not.toBeInTheDocument()
    expect(screen.queryByText('Charlie')).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Clear filters'))
    expect(screen.getByText('Bob')).toBeInTheDocument()
    expect(screen.getByText('Charlie')).toBeInTheDocument()
  })

  it('supports client-side pagination with singular and plural counts', () => {
    render(
      <DataTable
        columns={baseColumns}
        data={SAMPLE_DATA}
        pagination={{ singular: 'member', plural: 'members', pageSize: 2 }}
      />,
    )

    expect(screen.getByText('3 members')).toBeInTheDocument()
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument()
    expect(screen.getByText('Charlie')).toBeInTheDocument()
    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.queryByText('Bob')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Go to next page' }))
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument()
    expect(screen.getByText('Bob')).toBeInTheDocument()
    expect(screen.queryByText('Charlie')).not.toBeInTheDocument()
  })

  it('renders custom emptyState while keeping cursorPagination visible', () => {
    const onPrevious = vi.fn()
    const onNext = vi.fn()

    render(
      <DataTable
        columns={baseColumns}
        data={[]}
        emptyState={<div>No accounts found</div>}
        cursorPagination={{
          hasPrevious: true,
          nextPageToken: '',
          onPrevious,
          onNext,
        }}
      />,
    )

    expect(screen.getByText('No accounts found')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(onPrevious).toHaveBeenCalledTimes(1)
  })

  it('supports activeRowInformation side panel and controlled rowSelection', () => {
    function Harness() {
      const [activeRow, setActiveRow] = React.useState<SampleRow | undefined>()
      const [rowSelection, setRowSelection] = React.useState<RowSelectionState>(
        {},
      )

      const selectableColumns = React.useMemo<DataTableColumnDef<SampleRow>[]>(
        () => [
          {
            id: 'select',
            header: 'Select',
            cell: ({ row }) => (
              <Checkbox
                aria-label={`Select ${row.original.name}`}
                checked={row.getIsSelected()}
                onCheckedChange={(checked) => row.toggleSelected(checked)}
              />
            ),
          },
          ...baseColumns,
        ],
        [],
      )

      return (
        <div>
          <span data-testid="selected-count">
            {Object.keys(rowSelection).length}
          </span>
          <DataTable
            columns={selectableColumns}
            data={SAMPLE_DATA}
            getRowId={(row) => row.id}
            rowSelection={rowSelection}
            onRowSelectionChange={setRowSelection}
            activeRowInformation={{
              activeRow,
              setActiveRow,
              activeRowCard: (
                <div data-testid="active-card">
                  Active: {activeRow?.name ?? 'none'}
                </div>
              ),
            }}
          />
        </div>
      )
    }

    render(<Harness />)

    expect(screen.getByTestId('active-card')).toHaveTextContent(
      'Active: Charlie',
    )

    fireEvent.click(screen.getByText('Bob'))
    expect(screen.getByTestId('active-card')).toHaveTextContent('Active: Bob')

    fireEvent.click(screen.getByLabelText('Select Alice'))
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1')
  })

  it('sends a trimmed server search once typing pauses, keeps the text, and clears it', () => {
    vi.useFakeTimers()
    function Harness({ onQuery }: { onQuery: (query: string) => void }) {
      const [query, setQuery] = React.useState('')
      return (
        <DataTable
          columns={baseColumns}
          data={SAMPLE_DATA}
          serverSearch={{
            query,
            onQueryChange: (next) => {
              onQuery(next)
              setQuery(next)
            },
            placeholder: 'Search by name',
          }}
        />
      )
    }
    const onQuery = vi.fn()
    render(<Harness onQuery={onQuery} />)

    expect(
      screen.queryByRole('button', { name: 'Clear' }),
    ).not.toBeInTheDocument()
    const input = screen.getByRole('searchbox', { name: 'Search by name' })
    fireEvent.change(input, { target: { value: '  alice ' } })
    expect(onQuery).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(300))

    expect(onQuery).toHaveBeenCalledOnce()
    expect(onQuery).toHaveBeenLastCalledWith('alice')
    // Rows come from the server, so the table itself does not filter them.
    expect(screen.getByText('Charlie')).toBeInTheDocument()
    expect(screen.getByRole('searchbox')).toHaveValue('  alice ')

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(onQuery).toHaveBeenLastCalledWith('')
    expect(screen.getByRole('searchbox')).toHaveValue('')
    vi.useRealTimers()
  })

  it('adds a checkbox column that selects single rows or the whole page', () => {
    render(
      <DataTable
        columns={baseColumns}
        data={SAMPLE_DATA}
        getRowId={(row) => row.id}
        enableRowSelection
      />,
    )

    const rowBoxes = screen.getAllByRole('checkbox', { name: 'Select row' })
    expect(rowBoxes).toHaveLength(3)
    expect(screen.queryByText(/selected/)).not.toBeInTheDocument()

    fireEvent.click(rowBoxes[1]!)
    expect(screen.getByText('1 selected')).toBeInTheDocument()

    const selectAll = screen.getByRole('checkbox', {
      name: 'Select all rows on this page',
    })
    fireEvent.click(selectAll)
    expect(screen.getByText('3 selected')).toBeInTheDocument()

    fireEvent.click(selectAll)
    expect(screen.queryByText(/selected/)).not.toBeInTheDocument()
  })
})
