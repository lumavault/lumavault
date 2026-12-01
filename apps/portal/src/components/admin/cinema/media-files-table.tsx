import type { MediaFile } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumavault/ui/components/ui/table'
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

export function MediaFilesTable({ files }: { files: readonly MediaFile[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Filename</TableHead>
          <TableHead>Size</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Added</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {files.map((file) => (
          <TableRow key={file.id}>
            <TableCell className="font-medium">{file.filename}</TableCell>
            <TableCell className="tabular-nums">
              {formatBytes(file.sizeBytes)}
            </TableCell>
            <TableCell>
              <MatchStatus file={file} />
            </TableCell>
            <TableCell className="text-muted-foreground">
              {formatDate(file.addedAt)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
