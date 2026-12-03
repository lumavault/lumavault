import type { MediaFile } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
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
import { episodeCode } from '#/components/admin/cinema/match-target'
import { formatDate } from '#/lib/format'
import {
  LinkIcon,
  MoreHorizontalIcon,
  SubtitlesIcon,
  Trash2Icon,
} from 'lucide-react'

function MatchStatus({ file }: { file: MediaFile }) {
  switch (file.match.case) {
    case 'movie': {
      const movie = file.match.value
      return (
        <div className="flex items-center gap-2">
          <Badge variant="secondary">Movie</Badge>
          <span>
            {movie.title}
            {movie.releaseYear ? ` (${movie.releaseYear})` : ''}
          </span>
        </div>
      )
    }
    case 'episode': {
      const episode = file.match.value
      return (
        <div className="flex items-center gap-2">
          <Badge variant="secondary">Episode</Badge>
          <span>
            {episode.seriesTitle}{' '}
            {episodeCode(episode.seasonNumber, episode.episodeNumber)}
          </span>
        </div>
      )
    }
    default:
      return <Badge variant="outline">Unmatched</Badge>
  }
}

export interface MediaFileActions {
  onMatch: (file: MediaFile) => void
  onSubtitles: (file: MediaFile) => void
  onDelete: (file: MediaFile) => void
}

function FileActionsMenu({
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

export function createMediaFilesColumns(
  actions: MediaFileActions,
): DataTableColumnDef<MediaFile>[] {
  return [
    {
      accessorKey: 'filename',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Filename" />
      ),
      meta: { label: 'Filename', cellClassName: 'font-medium' },
    },
    {
      id: 'size',
      accessorFn: (row) => Number(row.sizeBytes),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Size" />
      ),
      meta: { label: 'Size', cellClassName: 'tabular-nums' },
      cell: ({ row }) => formatBytes(row.original.sizeBytes),
    },
    {
      id: 'status',
      accessorFn: (row) => row.match.case ?? 'unmatched',
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Status" />
      ),
      meta: { label: 'Status' },
      cell: ({ row }) => <MatchStatus file={row.original} />,
    },
    {
      id: 'addedAt',
      accessorFn: (row) => Number(row.addedAt?.seconds ?? 0n),
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="Added" />
      ),
      meta: { label: 'Added', cellClassName: 'text-muted-foreground' },
      cell: ({ row }) => formatDate(row.original.addedAt),
    },
    {
      id: 'actions',
      enableHiding: false,
      header: () => <span className="sr-only">Actions</span>,
      meta: { headerClassName: 'w-12', cellClassName: 'text-right' },
      cell: ({ row }) => (
        <FileActionsMenu file={row.original} actions={actions} />
      ),
    },
  ]
}
