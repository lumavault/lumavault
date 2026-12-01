import type { MediaFile } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  DataTableColumnHeader,
  type DataTableColumnDef,
} from '@lumavault/ui/data-table'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { formatDate } from '#/lib/format'

function pad(value: number): string {
  return value.toString().padStart(2, '0')
}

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
            {episode.seriesTitle} S{pad(episode.seasonNumber)}E
            {pad(episode.episodeNumber)}
          </span>
        </div>
      )
    }
    default:
      return <Badge variant="outline">Unmatched</Badge>
  }
}

export const mediaFilesColumns: DataTableColumnDef<MediaFile>[] = [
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
]
