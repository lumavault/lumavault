import {
  BackfillState,
  type MediaFile,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { formatDate } from '#/lib/format'
import {
  HardDriveIcon,
  LinkIcon,
  MoreHorizontalIcon,
  SubtitlesIcon,
  Trash2Icon,
} from 'lucide-react'

export interface MediaFileActions {
  onMatch: (file: MediaFile) => void
  onSubtitles: (file: MediaFile) => void
  onStorage: (file: MediaFile) => void
  onDelete: (file: MediaFile) => void
}

/**
 * Where a file stands in the re-download of old titles, shown only while it is queued or after
 * it failed. A failed file still plays; re-ingest or delete it.
 */
export function BackfillBadge({ state }: { state: BackfillState }) {
  if (state === BackfillState.QUEUED) {
    return (
      <Badge variant="outline" className="shrink-0">
        Re-download queued
      </Badge>
    )
  }
  if (state === BackfillState.FAILED) {
    return (
      <Badge
        variant="destructive"
        className="shrink-0"
        title="Its re-download ended without replacing it, as the Downloads card says. It still plays; re-ingest or delete it."
      >
        Re-download failed
      </Badge>
    )
  }
  return null
}

export function FileActionsMenu({
  file,
  actions,
}: {
  file: MediaFile
  actions: MediaFileActions
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${file.filename}`}
          />
        }
      >
        <MoreHorizontalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuItem onClick={() => actions.onMatch(file)}>
          <LinkIcon />
          Match…
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => actions.onSubtitles(file)}>
          <SubtitlesIcon />
          Subtitles…
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => actions.onStorage(file)}>
          <HardDriveIcon />
          Storage…
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="destructive"
          onClick={() => actions.onDelete(file)}
        >
          <Trash2Icon />
          Delete…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function createUnmatchedFilesColumns(
  actions: MediaFileActions,
): DataTableColumnDef<MediaFile>[] {
  return [
    {
      accessorKey: 'filename',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Filename" />
      ),
      meta: {
        label: 'Filename',
        cellClassName: 'font-medium',
        filterVariant: 'text',
      },
    },
    {
      id: 'size',
      accessorFn: (row) => Number(row.sizeBytes),
      // Raw byte counts and epoch seconds never appear on screen, so search skips them.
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
      id: 'addedAt',
      accessorFn: (row) => Number(row.addedAt?.seconds ?? 0n),
      enableGlobalFilter: false,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Added" />
      ),
      meta: {
        label: 'Added',
        cellClassName: 'lv-num text-muted-foreground',
        filterVariant: 'date',
      },
      cell: ({ row }) => formatDate(row.original.addedAt),
    },
    {
      id: 'actions',
      enableHiding: false,
      enableColumnFilter: false,
      header: () => <span className="sr-only">Actions</span>,
      meta: { headerClassName: 'w-12', cellClassName: 'text-right' },
      cell: ({ row }) => (
        <FileActionsMenu file={row.original} actions={actions} />
      ),
    },
  ]
}
