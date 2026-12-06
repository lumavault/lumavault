import type * as React from 'react'
import {
  ApiKeyKind,
  type ApiKey,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatDate } from '#/lib/format'
import {
  CircleCheckIcon,
  CircleOffIcon,
  HourglassIcon,
  InfinityIcon,
  Trash2Icon,
} from 'lucide-react'

import { expiryStatus, type ExpiryStatus } from './expiry-status'

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active', icon: CircleCheckIcon },
  { value: 'soon', label: 'Expiring soon', icon: HourglassIcon },
  { value: 'expired', label: 'Expired', icon: CircleOffIcon },
  { value: 'never', label: 'No expiry', icon: InfinityIcon },
] as const satisfies ReadonlyArray<{
  value: ExpiryStatus
  label: string
  icon: React.ComponentType<{ className?: string }>
}>

const KIND_LABELS: Partial<Record<ApiKeyKind, string>> = {
  [ApiKeyKind.SUPER_ADMIN]: 'Super-Admin',
  [ApiKeyKind.DOWNLOADER]: 'Downloader',
}

/** The status column only feeds the full view's filter, so it starts hidden. */
export const API_KEYS_INITIAL_VISIBILITY = { status: false }

export interface ApiKeysColumnsOptions {
  onRevoke: (key: ApiKey) => void
}

export function createApiKeysColumns({
  onRevoke,
}: ApiKeysColumnsOptions): DataTableColumnDef<ApiKey>[] {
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
      id: 'kind',
      accessorFn: (row) => KIND_LABELS[row.kind] ?? '',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Kind" />
      ),
      meta: { label: 'Kind' },
      cell: ({ row }) => (
        <Badge
          variant={
            row.original.kind === ApiKeyKind.DOWNLOADER
              ? 'secondary'
              : 'outline'
          }
        >
          {KIND_LABELS[row.original.kind] ?? 'Unknown'}
        </Badge>
      ),
    },
    {
      accessorKey: 'description',
      header: 'Description',
      meta: {
        label: 'Description',
        cellClassName: 'text-muted-foreground',
        filterVariant: 'text',
      },
      cell: ({ row }) => row.original.description || '—',
    },
    {
      id: 'shortId',
      // With the prefix, so a filter for the full lvk_ id or a fragment both match.
      accessorFn: (row) => `lvk_${row.shortId}`,
      header: 'Key',
      meta: { label: 'Key', filterVariant: 'text' },
      cell: ({ row }) => (
        <code className="rounded-md border bg-muted/50 px-1.5 py-0.5 font-mono text-[0.6875rem]">
          {`lvk_${row.original.shortId}`}
        </code>
      ),
    },
    {
      id: 'owner',
      accessorFn: (row) => row.owner?.name || row.owner?.email || '',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Owner" />
      ),
      meta: { label: 'Owner', filterVariant: 'select' },
      cell: ({ row }) => row.original.owner?.name || row.original.owner?.email,
    },
    {
      id: 'status',
      accessorFn: (row) => expiryStatus(row, Date.now()),
      // The status words are filter values, not visible text, so search skips them.
      enableGlobalFilter: false,
      header: 'Status',
      meta: {
        label: 'Status',
        filterVariant: 'select',
        filterOptions: STATUS_OPTIONS,
      },
      cell: ({ row }) =>
        STATUS_OPTIONS.find(
          (option) => option.value === expiryStatus(row.original, Date.now()),
        )?.label,
    },
    {
      id: 'createdAt',
      accessorFn: (row) => Number(row.createdAt?.seconds ?? 0n),
      // Raw epoch seconds never appear on screen, so search skips them.
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Created" />
      ),
      meta: {
        label: 'Created',
        cellClassName: 'lv-num text-muted-foreground',
        filterVariant: 'date',
      },
      cell: ({ row }) => formatDate(row.original.createdAt),
    },
    {
      id: 'expiresAt',
      // Keys without an expiry sort after every dated key.
      accessorFn: (row) =>
        row.expiresAt ? Number(row.expiresAt.seconds) : Number.MAX_SAFE_INTEGER,
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Expires" />
      ),
      meta: {
        label: 'Expires',
        cellClassName: 'lv-num text-muted-foreground',
        filterVariant: 'date',
      },
      cell: ({ row }) => {
        const status = expiryStatus(row.original, Date.now())
        if (status === 'never') return 'Never'
        return (
          <div className="flex flex-wrap items-center gap-2">
            {formatDate(row.original.expiresAt)}
            {status === 'expired' ? (
              <Badge variant="destructive">Expired</Badge>
            ) : status === 'soon' ? (
              <Badge
                variant="outline"
                className="border-amber-500/40 text-amber-700 dark:text-amber-300"
              >
                Expires soon
              </Badge>
            ) : null}
          </div>
        )
      },
    },
    {
      id: 'lastUsedAt',
      accessorFn: (row) => Number(row.lastUsedAt?.seconds ?? 0n),
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Last used" />
      ),
      meta: {
        label: 'Last used',
        cellClassName: 'lv-num text-muted-foreground',
        filterVariant: 'date',
      },
      cell: ({ row }) => formatDate(row.original.lastUsedAt, 'Never'),
    },
    {
      id: 'actions',
      enableHiding: false,
      enableSorting: false,
      enableColumnFilter: false,
      header: 'Action',
      meta: {
        headerClassName: 'text-right',
        cellClassName: 'text-right',
      },
      cell: ({ row }) => (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onRevoke(row.original)}
        >
          <Trash2Icon data-icon="inline-start" />
          Revoke
        </Button>
      ),
    },
  ]
}
