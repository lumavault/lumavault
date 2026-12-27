import type { MediaFile } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { CursorPagination } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { Input } from '@lumavault/ui/components/ui/input'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useDebouncedSearch } from '@lumavault/ui/hooks/use-debounced-search'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import {
  BackfillBadge,
  FileActionsMenu,
  type MediaFileActions,
} from '#/components/admin/cinema/media-files-columns'
import { MediaPoster } from '#/components/admin/cinema/media-poster'
import { formatDate } from '#/lib/format'
import { FilmIcon, XIcon } from 'lucide-react'

interface LibraryMoviesListProps {
  query: string
  onQueryChange: (query: string) => void
  files: MediaFile[]
  isPending: boolean
  errorMessage: string | undefined
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
  actions: MediaFileActions
}

export function LibraryMoviesList({
  query,
  onQueryChange,
  files,
  isPending,
  errorMessage,
  hasPrevious,
  nextPageToken,
  onPrevious,
  onNext,
  actions,
}: LibraryMoviesListProps) {
  const searchBox = useDebouncedSearch(query, onQueryChange)

  return (
    <div className="flex flex-col gap-4">
      <form
        role="search"
        className="relative max-w-sm"
        onSubmit={(event) => {
          event.preventDefault()
          searchBox.submit()
        }}
      >
        <Input
          type="search"
          value={searchBox.draft}
          onChange={(event) => searchBox.setDraft(event.target.value)}
          placeholder="Search movies"
          aria-label="Search movies"
          className={searchBox.draft ? 'pr-8' : undefined}
        />
        {searchBox.draft ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Clear"
            className="absolute top-1/2 right-1.5 -translate-y-1/2"
            onClick={searchBox.clear}
          >
            <XIcon />
          </Button>
        ) : null}
      </form>

      {isPending ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-18 w-full" />
          <Skeleton className="h-18 w-full" />
          <Skeleton className="h-18 w-full" />
        </div>
      ) : errorMessage ? (
        <StatusAlert variant="destructive" description={errorMessage} />
      ) : files.length === 0 ? (
        <EmptyState
          icon={<FilmIcon />}
          title={
            query
              ? 'No movies match this search.'
              : 'No matched movies in the library yet.'
          }
          description={
            query
              ? 'Try another title, or clear the search.'
              : 'Movies appear here once they are in the library.'
          }
        />
      ) : (
        <ul className="divide-y rounded-md border">
          {files.map((file) => {
            const movie =
              file.match.case === 'movie' ? file.match.value : undefined
            const title = movie?.title ?? file.filename
            const year = movie?.releaseYear
            return (
              <li key={file.id} className="flex items-center gap-3 px-4 py-3">
                <MediaPoster
                  title={title}
                  kind="movie"
                  posterUrl={movie?.posterUrl}
                  compact
                  className="w-10 rounded"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-baseline gap-1.5">
                    <TruncatedText className="font-medium">
                      {title}
                    </TruncatedText>
                    {year ? (
                      <span className="lv-num shrink-0 text-sm text-muted-foreground">
                        ({year})
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span className="lv-num">
                      {formatBytes(file.sizeBytes)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="lv-num">{formatDate(file.addedAt)}</span>
                    {movie ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <TruncatedText>{file.filename}</TruncatedText>
                      </>
                    ) : null}
                  </div>
                </div>
                <BackfillBadge state={file.backfillState} />
                <FileActionsMenu file={file} actions={actions} />
              </li>
            )
          })}
        </ul>
      )}

      <CursorPagination
        hasPrevious={hasPrevious}
        nextPageToken={nextPageToken}
        onPrevious={onPrevious}
        onNext={onNext}
      />
    </div>
  )
}
