import {
  EvictionFactorKind,
  type Eviction,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import {
  DataTable,
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { STORAGE_EVICTION_START_PERCENT } from '#/components/admin/cinema/constants'
import { formatDateTime } from '#/lib/format'
import { ArchiveIcon } from 'lucide-react'

const MAX_REASONS = 3

// Bonuses whose absence explains a low keep score, in the order they are shown.
const MISSING_BONUS_REASONS: [EvictionFactorKind, string][] = [
  [EvictionFactorKind.PLAYS, 'Not played recently'],
  [EvictionFactorKind.REQUESTS, 'No requests'],
  [EvictionFactorKind.PARTLY_WATCHED, 'Nobody partway through'],
  [EvictionFactorKind.RECENTLY_ADDED, 'Not added recently'],
  [EvictionFactorKind.MY_LIST, "Not on anyone's My List"],
]

// A factor left out of the breakdown counts as zero, so this works whether or not zero
// factors are stored.
function evictionReasons(eviction: Eviction): string[] {
  if (eviction.keepScore === undefined) return []
  const valueOf = (kind: EvictionFactorKind) =>
    eviction.factors.find((f) => f.kind === kind)?.value ?? 0
  const reasons: string[] = []
  if (valueOf(EvictionFactorKind.FAIR_SHARE) < 0) {
    reasons.push('Requester over fair share')
  }
  for (const [kind, reason] of MISSING_BONUS_REASONS) {
    if (valueOf(kind) <= 0) reasons.push(reason)
  }
  return reasons.slice(0, MAX_REASONS)
}

const REASON_OPTIONS = [
  'Requester over fair share',
  ...MISSING_BONUS_REASONS.map(([, reason]) => reason),
].map((reason) => ({ label: reason, value: reason }))

const HIDDEN_COLUMNS = { keepScore: false }

const COLUMNS: DataTableColumnDef<Eviction>[] = [
  {
    accessorKey: 'displayTitle',
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Title" />
    ),
    meta: {
      label: 'Title',
      cellClassName: 'font-medium',
      filterVariant: 'text',
    },
  },
  {
    id: 'size',
    accessorFn: (row) => Number(row.sizeBytes),
    // Raw bytes, epoch seconds and unrounded scores never appear on screen, so search skips them.
    enableGlobalFilter: false,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Size" />
    ),
    meta: {
      label: 'Size',
      cellClassName: 'lv-num',
      filterVariant: 'number',
      filterUnit: 'bytes',
    },
    cell: ({ row }) => formatBytes(row.original.sizeBytes),
  },
  {
    id: 'reasons',
    accessorFn: evictionReasons,
    enableSorting: false,
    header: () => 'Why',
    meta: {
      label: 'Why',
      filterVariant: 'select',
      filterOptions: REASON_OPTIONS,
    },
    cell: ({ row }) => (
      <div className="flex flex-wrap gap-1">
        {evictionReasons(row.original).map((reason) => (
          <Badge key={reason} variant="outline">
            {reason}
          </Badge>
        ))}
      </div>
    ),
  },
  {
    id: 'lastActivity',
    accessorFn: (row) => Number(row.lastActivityAt?.seconds ?? 0n),
    enableGlobalFilter: false,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Last activity" />
    ),
    meta: {
      label: 'Last activity',
      cellClassName: 'lv-num',
      filterVariant: 'date',
    },
    cell: ({ row }) => formatDateTime(row.original.lastActivityAt),
  },
  {
    id: 'evicted',
    accessorFn: (row) => Number(row.evictedAt?.seconds ?? 0n),
    enableGlobalFilter: false,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Evicted" />
    ),
    meta: { label: 'Evicted', cellClassName: 'lv-num', filterVariant: 'date' },
    cell: ({ row }) => formatDateTime(row.original.evictedAt),
  },
  {
    id: 'keepScore',
    accessorFn: (row) => row.keepScore,
    enableGlobalFilter: false,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Keep score" />
    ),
    meta: {
      label: 'Keep score',
      cellClassName: 'lv-num',
      filterVariant: 'number',
    },
    cell: ({ row }) =>
      row.original.keepScore === undefined ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        row.original.keepScore.toFixed(2)
      ),
  },
]

interface EvictionsCardProps {
  evictions: Eviction[]
  isPending: boolean
  errorMessage: string | undefined
  /** Search text the server matches against the evicted title. */
  query: string
  onQueryChange: (query: string) => void
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
}

export function EvictionsCard({
  evictions,
  isPending,
  errorMessage,
  query,
  onQueryChange,
  hasPrevious,
  nextPageToken,
  onPrevious,
  onNext,
}: EvictionsCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Evictions</CardTitle>
        <CardDescription>
          Files removed to keep the library under its cap, newest first. Each
          title stays in the catalog with its watch progress and can be
          requested again.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {/* Loading and errors render inside the table, so its search box stays to clear a search. */}
        <DataTable
          title="Evictions"
          rowNoun={{ singular: 'eviction', plural: 'evictions' }}
          columns={COLUMNS}
          data={errorMessage ? [] : evictions}
          getRowId={(row) => row.id}
          initialColumnVisibility={HIDDEN_COLUMNS}
          serverSearch={{
            query,
            onQueryChange,
            placeholder: 'Search evicted titles',
            shortcut: {
              id: 'admin.cinema.evictions.search',
              label: 'Search evictions',
            },
          }}
          emptyState={
            isPending ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : errorMessage ? (
              <StatusAlert variant="destructive" description={errorMessage} />
            ) : query ? (
              <EmptyState
                icon={<ArchiveIcon />}
                title="No matching evictions"
                description={`No evicted title matched "${query}".`}
              />
            ) : (
              <EmptyState
                icon={<ArchiveIcon />}
                title="Nothing evicted yet."
                description={`Files are evicted only when a capped library passes ${STORAGE_EVICTION_START_PERCENT}% of its cap.`}
              />
            )
          }
          cursorPagination={{
            hasPrevious,
            nextPageToken,
            onPrevious,
            onNext,
          }}
        />
      </CardContent>
    </Card>
  )
}
