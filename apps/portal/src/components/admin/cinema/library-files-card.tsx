import * as React from 'react'
import type {
  MediaFile,
  SeriesSummary,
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
import { LibraryMoviesList } from '#/components/admin/cinema/library-movies-list'
import { LibrarySeriesList } from '#/components/admin/cinema/library-series-list'
import { MatchDialog } from '#/components/admin/cinema/match-dialog'
import {
  createUnmatchedFilesColumns,
  type MediaFileActions,
} from '#/components/admin/cinema/media-files-columns'
import { SubtitlesDialog } from '#/components/admin/cinema/subtitles-dialog'
import { FilmIcon, Trash2Icon } from 'lucide-react'

export type LibraryTabKey = 'movies' | 'series' | 'unmatched'

interface LibraryFilesCardProps {
  tab: LibraryTabKey
  onTabChange: (tab: LibraryTabKey) => void
  query: string
  onQueryChange: (query: string) => void
  files: MediaFile[]
  series: SeriesSummary[]
  isPending: boolean
  errorMessage: string | undefined
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
}

export function LibraryFilesCard({
  tab,
  onTabChange,
  query,
  onQueryChange,
  files,
  series,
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
  const actions = React.useMemo<MediaFileActions>(
    () => ({
      onMatch: setMatchFile,
      onSubtitles: setSubtitlesFile,
      onDelete: (file) => setDeleteFiles([file]),
    }),
    [],
  )
  const unmatchedColumns = React.useMemo(
    () => createUnmatchedFilesColumns(actions),
    [actions],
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
          Browse matched movies and series, or match and clean up unmatched
          uploads.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Tabs
          value={tab}
          onValueChange={clearingSelection((value) =>
            onTabChange(value as LibraryTabKey),
          )}
        >
          <TabsList>
            <TabsTrigger value="movies">Movies</TabsTrigger>
            <TabsTrigger value="series">Series</TabsTrigger>
            <TabsTrigger value="unmatched">Unmatched</TabsTrigger>
          </TabsList>
        </Tabs>

        {tab === 'movies' ? (
          <LibraryMoviesList
            query={query}
            onQueryChange={onQueryChange}
            files={files}
            isPending={isPending}
            errorMessage={errorMessage}
            hasPrevious={hasPrevious}
            nextPageToken={nextPageToken}
            onPrevious={onPrevious}
            onNext={onNext}
            actions={actions}
          />
        ) : tab === 'series' ? (
          <LibrarySeriesList
            query={query}
            onQueryChange={onQueryChange}
            series={series}
            isPending={isPending}
            errorMessage={errorMessage}
            hasPrevious={hasPrevious}
            nextPageToken={nextPageToken}
            onPrevious={onPrevious}
            onNext={onNext}
            actions={actions}
            onDeleteFiles={setDeleteFiles}
          />
        ) : isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : errorMessage ? (
          <StatusAlert variant="destructive" description={errorMessage} />
        ) : (
          <DataTable
            columns={unmatchedColumns}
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
                    ? 'No unmatched files match this search.'
                    : 'No unmatched files.'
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
