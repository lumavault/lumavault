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
import { Trash2Icon } from 'lucide-react'

const EXPIRING_SOON_MS = 14 * 24 * 60 * 60 * 1000

type ExpiryStatus = 'never' | 'active' | 'soon' | 'expired'

const KIND_LABELS: Partial<Record<ApiKeyKind, string>> = {
  [ApiKeyKind.SUPER_ADMIN]: 'Super-Admin',
  [ApiKeyKind.DOWNLOADER]: 'Downloader',
}

function expiryStatus(key: ApiKey, now: number): ExpiryStatus {
  if (!key.expiresAt) return 'never'
  const expiresMs = Number(key.expiresAt.seconds) * 1000
  if (expiresMs <= now) return 'expired'
  if (expiresMs - now <= EXPIRING_SOON_MS) return 'soon'
  return 'active'
}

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
      meta: { label: 'Name', cellClassName: 'font-medium' },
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
            row.original.kind === ApiKeyKind.DOWNLOADER ? 'secondary' : 'outline'
          }
        >
          {KIND_LABELS[row.original.kind] ?? 'Unknown'}
        </Badge>
      ),
    },
    {
      accessorKey: 'description',
      header: 'Description',
      meta: { label: 'Description', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => row.original.description || '—',
    },
    {
      accessorKey: 'shortId',
      header: 'Key',
      meta: { label: 'Key', cellClassName: 'font-mono text-xs' },
      cell: ({ row }) => `lvk_${row.original.shortId}`,
    },
    {
      id: 'owner',
      accessorFn: (row) => row.owner?.name || row.owner?.email || '',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Owner" />
      ),
      meta: { label: 'Owner' },
      cell: ({ row }) => row.original.owner?.name || row.original.owner?.email,
    },
    {
      id: 'createdAt',
      accessorFn: (row) => Number(row.createdAt?.seconds ?? 0n),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Created" />
      ),
      meta: { label: 'Created', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => formatDate(row.original.createdAt),
    },
    {
      id: 'expiresAt',
      accessorFn: (row) =>
        row.expiresAt ? Number(row.expiresAt.seconds) : Number.MAX_SAFE_INTEGER,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Expires" />
      ),
      meta: { label: 'Expires', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => {
        const status = expiryStatus(row.original, Date.now())
        if (status === 'never') return 'Never'
        return (
          <div className="flex flex-wrap items-center gap-2">
            {formatDate(row.original.expiresAt)}
            {status === 'expired' ? (
              <Badge variant="destructive">Expired</Badge>
            ) : status === 'soon' ? (
              <Badge variant="outline">Expires soon</Badge>
            ) : null}
          </div>
        )
      },
    },
    {
      id: 'lastUsedAt',
      accessorFn: (row) => Number(row.lastUsedAt?.seconds ?? 0n),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Last used" />
      ),
      meta: { label: 'Last used', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => formatDate(row.original.lastUsedAt, 'Never'),
    },
    {
      id: 'actions',
      enableHiding: false,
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
