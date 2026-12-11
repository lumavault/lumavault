import type { Source } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { Checkbox } from '@lumavault/ui/components/ui/checkbox'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatDateTime } from '#/lib/format'
import { Trash2Icon } from 'lucide-react'

const SOURCE_STATUS_OPTIONS = [
  { label: 'Enabled', value: 'true' },
  { label: 'Disabled', value: 'false' },
] as const

/** Columns the full table view can show but the card leaves hidden. */
export const SOURCES_HIDDEN_COLUMNS = { lastChecked: false, added: false }

export function createSourcesColumns(actions: {
  onToggle: (source: Source, enabled: boolean) => void
  onRemove: (source: Source) => void
  isToggling: boolean
}): DataTableColumnDef<Source>[] {
  return [
    {
      accessorKey: 'name',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Name" />
      ),
      meta: {
        label: 'Name',
        cellClassName: 'font-medium',
        filterVariant: 'text',
      },
    },
    {
      accessorKey: 'manifestUrl',
      enableSorting: false,
      header: () => 'Manifest link',
      meta: {
        label: 'Manifest link',
        cellClassName: 'max-w-64 truncate text-muted-foreground',
        filterVariant: 'text',
      },
    },
    {
      id: 'status',
      accessorFn: (row) => row.enabled,
      // Raw flags and epoch seconds never appear on screen, so search skips them.
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Status" />
      ),
      meta: {
        label: 'Status',
        filterVariant: 'select',
        filterOptions: SOURCE_STATUS_OPTIONS,
      },
      cell: ({ row }) => (
        <Badge variant={row.original.enabled ? 'secondary' : 'outline'}>
          {row.original.enabled ? 'Enabled' : 'Disabled'}
        </Badge>
      ),
    },
    {
      accessorKey: 'lastError',
      enableSorting: false,
      header: () => 'Last error',
      meta: {
        label: 'Last error',
        cellClassName: 'max-w-64 whitespace-normal text-destructive',
        filterVariant: 'text',
      },
      cell: ({ row }) =>
        row.original.lastError || (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      id: 'lastChecked',
      accessorFn: (row) => Number(row.lastCheckedAt?.seconds ?? 0n),
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Last checked" />
      ),
      meta: {
        label: 'Last checked',
        cellClassName: 'lv-num text-muted-foreground',
        filterVariant: 'date',
      },
      cell: ({ row }) => formatDateTime(row.original.lastCheckedAt),
    },
    {
      id: 'added',
      accessorFn: (row) => Number(row.createdAt?.seconds ?? 0n),
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Added" />
      ),
      meta: {
        label: 'Added',
        cellClassName: 'lv-num text-muted-foreground',
        filterVariant: 'date',
      },
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      id: 'enabled',
      enableSorting: false,
      enableHiding: false,
      enableColumnFilter: false,
      header: () => 'Enabled',
      meta: { label: 'Enabled' },
      cell: ({ row }) => (
        <Checkbox
          aria-label={`Enable ${row.original.name}`}
          checked={row.original.enabled}
          disabled={actions.isToggling}
          onCheckedChange={(checked) => actions.onToggle(row.original, checked)}
        />
      ),
    },
    {
      id: 'actions',
      enableSorting: false,
      enableHiding: false,
      enableColumnFilter: false,
      header: () => <span className="sr-only">Actions</span>,
      meta: { headerClassName: 'w-12', cellClassName: 'text-right' },
      cell: ({ row }) => (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${row.original.name}`}
          onClick={() => actions.onRemove(row.original)}
        >
          <Trash2Icon />
        </Button>
      ),
    },
  ]
}
