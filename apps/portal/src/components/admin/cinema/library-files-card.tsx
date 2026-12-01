import * as React from 'react'
import {
  MediaFileFilter,
  type MediaFile,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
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
import { Tabs, TabsList, TabsTrigger } from '@lumavault/ui/components/ui/tabs'
import { DataTable } from '@lumavault/ui/data-table'
import { DeleteFileDialog } from '#/components/admin/cinema/delete-file-dialog'
import { MatchDialog } from '#/components/admin/cinema/match-dialog'
import { createMediaFilesColumns } from '#/components/admin/cinema/media-files-columns'
import { FilmIcon } from 'lucide-react'

export const LIBRARY_FILTERS = {
  all: { value: MediaFileFilter.ALL, empty: 'No files in the library yet.' },
  matched: { value: MediaFileFilter.MATCHED, empty: 'No matched files.' },
  unmatched: { value: MediaFileFilter.UNMATCHED, empty: 'No unmatched files.' },
} as const

export type LibraryFilterKey = keyof typeof LIBRARY_FILTERS

interface LibraryFilesCardProps {
  filter: LibraryFilterKey
  onFilterChange: (filter: LibraryFilterKey) => void
  files: MediaFile[]
  isPending: boolean
  errorMessage: string | undefined
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
}

export function LibraryFilesCard({
  filter,
  onFilterChange,
  files,
  isPending,
  errorMessage,
  hasPrevious,
  nextPageToken,
  onPrevious,
  onNext,
}: LibraryFilesCardProps) {
  const [matchFile, setMatchFile] = React.useState<MediaFile | null>(null)
  const [deleteFile, setDeleteFile] = React.useState<MediaFile | null>(null)
  const columns = React.useMemo(
    () =>
      createMediaFilesColumns({
        onMatch: setMatchFile,
        onDelete: setDeleteFile,
      }),
    [],
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>Library files</CardTitle>
        <CardDescription>
          New uploads start unmatched until they are linked to a movie or
          episode.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Tabs
          value={filter}
          onValueChange={(value) => onFilterChange(value as LibraryFilterKey)}
        >
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="matched">Matched</TabsTrigger>
            <TabsTrigger value="unmatched">Unmatched</TabsTrigger>
          </TabsList>
        </Tabs>

        {isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : errorMessage ? (
          <StatusAlert variant="destructive" description={errorMessage} />
        ) : (
          <DataTable
            columns={columns}
            data={files}
            getRowId={(row) => row.id}
            emptyState={
              <EmptyState
                icon={<FilmIcon />}
                title={LIBRARY_FILTERS[filter].empty}
              />
            }
            cursorPagination={{
              hasPrevious,
              nextPageToken,
              onPrevious,
              onNext,
            }}
          />
        )}
      </CardContent>
      {matchFile ? (
        <MatchDialog
          key={matchFile.id}
          file={matchFile}
          onClose={() => setMatchFile(null)}
        />
      ) : null}
      <DeleteFileDialog file={deleteFile} onClose={() => setDeleteFile(null)} />
    </Card>
  )
}
