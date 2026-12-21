import { act, fireEvent, render, screen, within } from '@testing-library/react'
import {
  DataTable,
  DataTableColumnHeader,
  filterFn_dataTable,
  toEpochMs,
  type DataTableColumnDef,
} from '#data-table'
import { ShortcutsProvider, useShortcutAction } from '#shortcuts'
import { describe, expect, it, vi } from 'vitest'

interface Person {
  id: string
  name: string
  role: string
  storage: number
  joined: number
}

const PEOPLE: Person[] = [
  { id: '1', name: 'Ada', role: 'Owner', storage: 500, joined: 1_700_000_000 },
  {
    id: '2',
    name: 'Grace',
    role: 'Member',
    storage: 50,
    joined: 1_710_000_000,
  },
  { id: '3', name: 'Linus', role: 'Member', storage: 5, joined: 1_720_000_000 },
  {
    id: '4',
    name: 'Barbara',
    role: 'Admin',
    storage: 900,
    joined: 1_730_000_000,
  },
]

const columns: DataTableColumnDef<Person>[] = [
  {
    accessorKey: 'name',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Name" />
    ),
    meta: { label: 'Name' },
  },
  { accessorKey: 'role', header: 'Role', meta: { label: 'Role' } },
  {
    accessorKey: 'storage',
    header: 'Storage',
    meta: { label: 'Storage', filterVariant: 'number' },
  },
  {
    accessorKey: 'joined',
    header: 'Joined',
    meta: { label: 'Joined', filterVariant: 'date' },
  },
  {
    id: 'actions',
    header: 'Action',
    cell: ({ row }) => <button type="button">Edit {row.original.name}</button>,
  },
]

function renderTable(
  props: Partial<React.ComponentProps<typeof DataTable<Person>>> = {},
) {
  return render(
    <ShortcutsProvider>
      <DataTable
        title="People"
        columns={columns}
        data={PEOPLE}
        getRowId={(row) => row.id}
        {...props}
      />
    </ShortcutsProvider>,
  )
}

function openMaximized() {
  fireEvent.click(screen.getByRole('button', { name: 'Maximize People' }))
  return screen.getByRole('dialog', { name: 'People' })
}

function isInert(element: Element): boolean {
  for (
    let current: Element | null = element;
    current;
    current = current.parentElement
  ) {
    if ((current as HTMLElement).inert === true) return true
  }
  return false
}

describe('DataTable maximized view', () => {
  it('shows a row count and a maximize button inline, and mounts nothing extra while closed', () => {
    renderTable()
    expect(screen.getByText('4 rows')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getAllByText('Ada')).toHaveLength(1)
  })

  it('opens a full-screen view that replaces the inline table and closes with Escape', () => {
    renderTable()
    const dialog = openMaximized()

    expect(within(dialog).getByText('Ada')).toBeInTheDocument()
    expect(screen.getAllByText('Ada')).toHaveLength(1)
    expect(screen.getByText('Open in full view')).toBeInTheDocument()

    act(() => {
      fireEvent.keyDown(dialog, { key: 'Escape' })
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('Ada')).toBeInTheDocument()
  })

  it('opens from the f shortcut', () => {
    renderTable()
    act(() => {
      fireEvent.keyDown(window, { key: 'f' })
    })
    expect(screen.getByRole('dialog', { name: 'People' })).toBeInTheDocument()
  })

  it('searches across columns and keeps the search as a chip after closing', () => {
    renderTable()
    const dialog = openMaximized()

    fireEvent.change(
      within(dialog).getByRole('textbox', { name: 'Search People' }),
      {
        target: { value: 'member' },
      },
    )
    expect(within(dialog).getByText('Grace')).toBeInTheDocument()
    expect(within(dialog).queryByText('Ada')).not.toBeInTheDocument()
    expect(within(dialog).getByText('2 of 4 rows match')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: /^Close/ }))
    expect(screen.getByText('2 of 4 rows')).toBeInTheDocument()
    expect(screen.getByText('Search')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByText('Ada')).toBeInTheDocument()
  })

  it('sends search to the server in a server-paged table, and / focuses that box', () => {
    vi.useFakeTimers()
    try {
      const onQueryChange = vi.fn()
      renderTable({
        serverSearch: { query: '', onQueryChange, placeholder: 'Search people' },
        cursorPagination: {
          hasPrevious: false,
          nextPageToken: 'next',
          onPrevious: vi.fn(),
          onNext: vi.fn(),
        },
      })
      const dialog = openMaximized()

      expect(
        within(dialog).queryByRole('textbox', { name: 'Search People' }),
      ).not.toBeInTheDocument()
      const box = within(dialog).getByRole('searchbox', {
        name: 'Search people',
      })
      act(() => {
        fireEvent.keyDown(dialog, { key: '/' })
      })
      expect(box).toHaveFocus()

      fireEvent.change(box, { target: { value: 'linus' } })
      // Every loaded row stays: the server decides what matches.
      expect(within(dialog).getByText('Ada')).toBeInTheDocument()
      act(() => {
        vi.runAllTimers()
      })
      expect(onQueryChange).toHaveBeenCalledWith('linus')
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives a server-paged table without server search no search box', () => {
    renderTable({
      cursorPagination: {
        hasPrevious: false,
        nextPageToken: 'next',
        onPrevious: vi.fn(),
        onNext: vi.fn(),
      },
    })
    const dialog = openMaximized()
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('searchbox')).not.toBeInTheDocument()
  })

  it('adds a number range filter from the filter menu and removes it from its chip', async () => {
    renderTable()
    const dialog = openMaximized()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Filter' }))
    fireEvent.click(await screen.findByRole('option', { name: /Storage/ }))
    fireEvent.change(await screen.findByLabelText('At least'), {
      target: { value: '100' },
    })

    expect(within(dialog).getByText('Ada')).toBeInTheDocument()
    expect(within(dialog).getByText('Barbara')).toBeInTheDocument()
    expect(within(dialog).queryByText('Grace')).not.toBeInTheDocument()
    expect(within(dialog).getByText('≥ 100')).toBeInTheDocument()

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Remove Storage filter' }),
    )
    expect(within(dialog).getByText('Grace')).toBeInTheDocument()
  })

  it('types byte filters in GB and describes them as sizes', async () => {
    const GiB = 1024 ** 3
    const byteColumns = columns.map((column) =>
      'accessorKey' in column && column.accessorKey === 'storage'
        ? {
            ...column,
            accessorFn: (row: Person) => row.storage * GiB,
            accessorKey: undefined,
            id: 'storage',
            meta: {
              label: 'Storage',
              filterVariant: 'number' as const,
              filterUnit: 'bytes' as const,
            },
          }
        : column,
    ) as DataTableColumnDef<Person>[]
    renderTable({ columns: byteColumns })
    const dialog = openMaximized()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Filter' }))
    fireEvent.click(await screen.findByRole('option', { name: /Storage/ }))
    const atLeast = await screen.findByLabelText('At least')
    expect(atLeast).toHaveAttribute('placeholder', '5')
    expect(screen.getAllByText('GB').length).toBeGreaterThan(0)
    fireEvent.change(atLeast, { target: { value: '100' } })

    expect(within(dialog).getByText('Ada')).toBeInTheDocument()
    expect(within(dialog).queryByText('Grace')).not.toBeInTheDocument()
    expect(within(dialog).getByText('≥ 100 GB')).toBeInTheDocument()
  })

  it('moves a row cursor with j and k, selects with x, and opens with Enter', () => {
    const onRowOpen = vi.fn()
    renderTable({ enableRowSelection: true, onRowOpen })
    const dialog = openMaximized()

    act(() => {
      fireEvent.keyDown(dialog, { key: 'j' })
      fireEvent.keyDown(dialog, { key: 'j' })
      fireEvent.keyDown(dialog, { key: 'k' })
    })
    const current = dialog.querySelector('[aria-current="true"]')
    expect(current).toHaveTextContent('Ada')

    act(() => {
      fireEvent.keyDown(dialog, { key: 'x' })
    })
    expect(within(dialog).getByText(/1 selected/)).toBeInTheDocument()

    act(() => {
      fireEvent.keyDown(dialog, { key: 'Enter' })
    })
    expect(onRowOpen).toHaveBeenCalledWith(PEOPLE[0])
  })

  it('shows every loaded row while maximized and restores the inline page size after', () => {
    renderTable({ pagination: { pageSize: 2 } })
    expect(screen.queryByText('Linus')).not.toBeInTheDocument()

    const dialog = openMaximized()
    expect(within(dialog).getByText('Linus')).toBeInTheDocument()
    expect(within(dialog).getByText('Barbara')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: /^Close/ }))
    expect(screen.getByText('Ada')).toBeInTheDocument()
    expect(screen.queryByText('Linus')).not.toBeInTheDocument()
  })

  it('can be turned off', () => {
    renderTable({ expandable: false })
    expect(
      screen.queryByRole('button', { name: 'Maximize People' }),
    ).not.toBeInTheDocument()
  })

  it('searches text columns only, so digits inside raw numbers and epoch times do not match', () => {
    renderTable()
    const dialog = openMaximized()

    fireEvent.change(
      within(dialog).getByRole('textbox', { name: 'Search People' }),
      { target: { value: '17' } },
    )
    expect(
      within(dialog).getByText('No rows match these filters.'),
    ).toBeInTheDocument()
  })

  it('focuses the first control of the highlighted row on Enter, and takes focus back when the cursor moves on', () => {
    const twoControls: DataTableColumnDef<Person>[] = [
      ...columns.slice(0, -1),
      {
        id: 'edit',
        header: 'Edit',
        cell: ({ row }) => (
          <button type="button">Edit {row.original.name}</button>
        ),
      },
      {
        id: 'remove',
        header: 'Remove',
        cell: ({ row }) => (
          <button type="button">Remove {row.original.name}</button>
        ),
      },
    ]
    renderTable({ columns: twoControls, enableRowSelection: true })
    const dialog = openMaximized()

    fireEvent.keyDown(dialog, { key: 'j' })
    fireEvent.keyDown(dialog, { key: 'Enter' })
    const editAda = within(dialog).getByRole('button', { name: 'Edit Ada' })
    expect(editAda).toHaveFocus()

    fireEvent.keyDown(editAda, { key: 'j' })
    expect(dialog).toHaveFocus()

    fireEvent.keyDown(dialog, { key: 'Enter' })
    expect(
      within(dialog).getByRole('button', { name: 'Edit Grace' }),
    ).toHaveFocus()
  })

  it('gives the f key to the first table that can open its full view', () => {
    render(
      <ShortcutsProvider>
        <DataTable
          title="Nothing"
          columns={columns}
          data={[]}
          emptyState={<p>Nothing yet</p>}
        />
        <DataTable
          title="People"
          columns={columns}
          data={PEOPLE}
          getRowId={(row) => row.id}
        />
      </ShortcutsProvider>,
    )
    fireEvent.keyDown(window, { key: 'f' })
    expect(screen.getByRole('dialog', { name: 'People' })).toBeInTheDocument()
  })

  it('returns focus to the Maximize button after closing', () => {
    renderTable()
    const maximize = screen.getByRole('button', { name: 'Maximize People' })
    maximize.focus()
    fireEvent.click(maximize)
    const dialog = screen.getByRole('dialog', { name: 'People' })

    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(
      screen.getByRole('button', { name: 'Maximize People' }),
    ).toHaveFocus()
  })

  it('keeps the placeholder as tall as the inline table, so the page keeps its scroll spot', () => {
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(480)
    try {
      renderTable()
      openMaximized()
      expect(screen.getByText('Open in full view')).toHaveStyle({
        minHeight: '480px',
      })
    } finally {
      height.mockRestore()
    }
  })

  it('unlocks the page when two stacked views unmount together', () => {
    const { container, unmount } = render(
      <ShortcutsProvider>
        <DataTable title="People" columns={columns} data={PEOPLE} />
        <DataTable title="Others" columns={columns} data={PEOPLE} />
      </ShortcutsProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Maximize People' }))
    fireEvent.click(screen.getByRole('button', { name: 'Maximize Others' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(2)
    expect(document.body.style.overflow).toBe('hidden')

    unmount()
    expect(document.body.style.overflow).toBe('')
    expect(isInert(container)).toBe(false)
  })

  it('keeps live regions such as toasts reachable while the page behind is inert', () => {
    render(
      <ShortcutsProvider>
        <p>Page text</p>
        <section aria-live="polite">
          <button type="button">Dismiss toast</button>
        </section>
        <DataTable title="People" columns={columns} data={PEOPLE} />
      </ShortcutsProvider>,
    )
    const dialog = openMaximized()

    expect(isInert(screen.getByText('Page text'))).toBe(true)
    expect(isInert(dialog)).toBe(false)
    expect(isInert(screen.getByRole('button', { name: 'Dismiss toast' }))).toBe(
      false,
    )

    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(isInert(screen.getByText('Page text'))).toBe(false)
  })

  it('gives a guessed select column its own faceted button whose options ignore the search', async () => {
    renderTable()
    const dialog = openMaximized()
    fireEvent.change(
      within(dialog).getByRole('textbox', { name: 'Search People' }),
      { target: { value: 'grace' } },
    )

    fireEvent.click(within(dialog).getByRole('button', { name: 'Filter' }))
    expect(
      screen.queryByRole('option', { name: /Role/ }),
    ).not.toBeInTheDocument()
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /^Role/ }))
    expect(
      await screen.findByRole('option', { name: /Owner/ }),
    ).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Admin/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('option', { name: /Member/ }))
    expect(
      within(dialog).getByRole('button', { name: /^Role.*Member/ }),
    ).toBeInTheDocument()
    expect(within(dialog).queryByText('is Member')).not.toBeInTheDocument()
  })

  it('shows row density as toggle buttons', () => {
    window.localStorage.clear()
    renderTable()
    const dialog = openMaximized()

    expect(
      within(dialog).getByRole('button', {
        name: 'Comfortable rows',
        pressed: true,
      }),
    ).toBeInTheDocument()
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Compact rows' }),
    )
    expect(
      within(dialog).getByRole('button', {
        name: 'Compact rows',
        pressed: true,
      }),
    ).toBeInTheDocument()
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument()
    window.localStorage.clear()
  })

  it('does not look up a missing selection column, which warns in development', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const nodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    try {
      renderTable()
      const dialog = openMaximized()
      fireEvent.keyDown(dialog, { key: 'j' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Columns' }))
    } finally {
      process.env.NODE_ENV = nodeEnv
    }
    expect(warn.mock.calls.flat().join(' ')).not.toContain('does not exist')
    warn.mockRestore()
  })

  it('redraws only the rows whose highlight changed when the cursor moves', () => {
    const renders = vi.fn<(id: string) => void>()
    const counted: DataTableColumnDef<Person>[] = [
      ...columns,
      {
        id: 'probe',
        header: 'Probe',
        cell: ({ row }) => {
          renders(row.id)
          return null
        },
      },
    ]
    renderTable({ columns: counted })
    const dialog = openMaximized()

    fireEvent.keyDown(dialog, { key: 'j' })
    renders.mockClear()
    fireEvent.keyDown(dialog, { key: 'j' })
    expect(renders.mock.calls.map(([id]) => id).sort()).toEqual(['1', '2'])
  })

  it('still redraws rows when the data or the column order changes', async () => {
    const { rerender } = render(
      <ShortcutsProvider>
        <DataTable
          title="People"
          columns={columns}
          data={PEOPLE}
          getRowId={(row) => row.id}
        />
      </ShortcutsProvider>,
    )
    rerender(
      <ShortcutsProvider>
        <DataTable
          title="People"
          columns={columns}
          data={PEOPLE.map((person) =>
            person.id === '1' ? { ...person, name: 'Ada Lovelace' } : person,
          )}
          getRowId={(row) => row.id}
        />
      </ShortcutsProvider>,
    )
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument()

    const dialog = openMaximized()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Columns' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Move Name down' }),
    )
    const firstCell = dialog.querySelector('tbody tr td')
    expect(firstCell).toHaveTextContent('Owner')
  })
})

describe('filterFn_dataTable', () => {
  const row = (value: unknown) =>
    ({ getValue: () => value }) as unknown as Parameters<
      typeof filterFn_dataTable
    >[0]

  it('matches text, option sets, number ranges and day ranges', () => {
    expect(filterFn_dataTable(row('Grace Hopper'), 'x', 'hop')).toBe(true)
    expect(filterFn_dataTable(row('Owner'), 'x', ['Admin', 'Owner'])).toBe(true)
    expect(filterFn_dataTable(row(3), 'x', ['1', '2'])).toBe(false)
    expect(
      filterFn_dataTable(row(50), 'x', { kind: 'number', min: 10, max: 60 }),
    ).toBe(true)
    expect(filterFn_dataTable(row(5n), 'x', { kind: 'number', min: 10 })).toBe(
      false,
    )

    const noon = new Date(2024, 2, 15, 12).getTime()
    expect(
      filterFn_dataTable(row(noon / 1000), 'x', {
        kind: 'date',
        from: '2024-03-15',
        to: '2024-03-15',
      }),
    ).toBe(true)
    expect(
      filterFn_dataTable(row(noon), 'x', { kind: 'date', to: '2024-03-14' }),
    ).toBe(false)
  })

  it('never matches search text against the words of an object', () => {
    expect(
      filterFn_dataTable(row({ seconds: 1_700_000_000n }), 'x', 'object'),
    ).toBe(false)
    expect(filterFn_dataTable(row(['Owner', 'Admin']), 'x', 'adm')).toBe(true)
  })

  it('ends an until day at the next local midnight, even on days DST makes 23 or 25 hours long', () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      // Guards the setup: the clocks change on these days in this zone.
      expect(new Date(2024, 10, 3).getTimezoneOffset()).not.toBe(
        new Date(2024, 10, 4).getTimezoneOffset(),
      )
      expect(
        filterFn_dataTable(row(new Date(2024, 10, 3, 23, 30)), 'x', {
          kind: 'date',
          to: '2024-11-03',
        }),
      ).toBe(true)
      expect(
        filterFn_dataTable(row(new Date(2024, 2, 11, 0, 30)), 'x', {
          kind: 'date',
          to: '2024-03-10',
        }),
      ).toBe(false)
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('reads seconds, milliseconds, ISO strings and Timestamp messages as dates', () => {
    expect(toEpochMs(1_700_000_000)).toBe(1_700_000_000_000)
    expect(toEpochMs(1_700_000_000_000)).toBe(1_700_000_000_000)
    expect(toEpochMs({ seconds: 1_700_000_000n, nanos: 5_000_000 })).toBe(
      1_700_000_000_005,
    )
    expect(toEpochMs('2024-01-01T00:00:00Z')).toBe(Date.UTC(2024, 0, 1))
    expect(toEpochMs(0)).toBeUndefined()
  })

  it('keeps page shortcuts quiet while the view is open', () => {
    const pageAction = vi.fn()
    function PageKey() {
      useShortcutAction({
        id: 'page.tab',
        label: 'Show tab',
        keys: '2',
        run: pageAction,
      })
      return null
    }
    render(
      <ShortcutsProvider>
        <PageKey />
        <DataTable
          title="People"
          columns={columns}
          data={PEOPLE}
          getRowId={(row) => row.id}
        />
      </ShortcutsProvider>,
    )
    openMaximized()
    fireEvent.keyDown(window, { key: '2' })
    expect(pageAction).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: '2' })
    expect(pageAction).toHaveBeenCalledTimes(1)
  })
})
