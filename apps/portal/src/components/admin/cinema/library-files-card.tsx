import * as React from 'react'
import {
  MediaFileFilter,
  type MediaFile,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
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
import { DataTable, type RowSelectionState } from '@lumavault/ui/data-table'
import { DeleteFileDialog } from '#/components/admin/cinema/delete-file-dialog'
import { MatchDialog } from '#/components/admin/cinema/match-dialog'
import { createMediaFilesColumns } from '#/components/admin/cinema/media-files-columns'
import { SubtitlesDialog } from '#/components/admin/cinema/subtitles-dialog'
import { FilmIcon, Trash2Icon } from 'lucide-react'

export const LIBRARY_FILTERS = {
  all: { value: MediaFileFilter.ALL, empty: 'No files in the library yet.' },
  matched: { value: MediaFileFilter.MATCHED, empty: 'No matched files.' },
  unmatched: { value: MediaFileFilter.UNMATCHED, empty: 'No unmatched files.' },
} as const

export type LibraryFilterKey = keyof typeof LIBRARY_FILTERS

interface LibraryFilesCardProps {
  filter: LibraryFilterKey
  onFilterChange: (filter: LibraryFilterKey) => void
  query: string
  onQueryChange: (query: string) => void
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
  query,
  onQueryChange,
  files,
  isPending,
  errorMessage,
  hasPrevious,
  nextPageToken,
  onPrevious,
  onNext,
}: LibraryFilesCardProps) {
  const [matchFile, setMatchFile] = React.useState<MediaFile | null>(null)
  const [subtitlesFile, setSubtitlesFile] = React.useState<MediaFile | null>(
    null,
  )
  const [deleteFiles, setDeleteFiles] = React.useState<MediaFile[]>([])
  const [rowSelection, setRowSelection] = React.useState<RowSelectionState>({})
  const columns = React.useMemo(
    () =>
      createMediaFilesColumns({
        onMatch: setMatchFile,
        onSubtitles: setSubtitlesFile,
        onDelete: (file) => setDeleteFiles([file]),
      }),
    [],
  )
  const selectedFiles = files.filter((file) => rowSelection[file.id])

  // Selection covers only the rows on screen, so it clears whenever the rows change.
  function clearingSelection<A extends unknown[]>(fn: (...args: A) => void) {
    return (...args: A) => {
      setRowSelection({})
      fn(...args)
    }
  }

  function handleDeleted(ids: string[]) {
    setDeleteFiles((current) =>
      current.filter((file) => !ids.includes(file.id)),
    )
    setRowSelection((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([id]) => !ids.includes(id)),
      ),
    )
  }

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
          onValueChange={clearingSelection((value) =>
            onFilterChange(value as LibraryFilterKey),
          )}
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
            enableRowSelection
            rowSelection={rowSelection}
            onRowSelectionChange={setRowSelection}
            serverSearch={{
              query,
              onQueryChange: clearingSelection(onQueryChange),
              placeholder: 'Search by filename',
            }}
            actionButton={
              selectedFiles.length > 0 ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => setDeleteFiles(selectedFiles)}
                >
                  <Trash2Icon data-icon="inline-start" />
                  Delete selected
                </Button>
              ) : null
            }
            emptyState={
              <EmptyState
                icon={<FilmIcon />}
                title={
                  query
                    ? 'No files match this search.'
                    : LIBRARY_FILTERS[filter].empty
                }
              />
            }
            cursorPagination={{
              hasPrevious,
              nextPageToken,
              onPrevious: clearingSelection(onPrevious),
              onNext: clearingSelection(onNext),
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
      {subtitlesFile ? (
        <SubtitlesDialog
          key={subtitlesFile.id}
          file={subtitlesFile}
          onClose={() => setSubtitlesFile(null)}
        />
      ) : null}
      <DeleteFileDialog
        files={deleteFiles}
        onDeleted={handleDeleted}
        onClose={() => setDeleteFiles([])}
      />
    </Card>
  )
}
