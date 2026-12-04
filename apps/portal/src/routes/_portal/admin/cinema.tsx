import * as React from 'react'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { useCursorPagination } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import {
  LIBRARY_FILTERS,
  LibraryFilesCard,
  type LibraryFilterKey,
} from '#/components/admin/cinema/library-files-card'
import { DownloadsCard } from '#/components/admin/cinema/sources/downloads-card'
import { EvictionsCard } from '#/components/admin/cinema/sources/evictions-card'
import { QualityCard } from '#/components/admin/cinema/sources/quality-card'
import { SourcesCard } from '#/components/admin/cinema/sources/sources-card'
import { StorageCard } from '#/components/admin/cinema/sources/storage-card'
import { cinemaUploads } from '#/components/admin/cinema/upload-queue'
import { rpcErrorMessage } from '#/lib/format'
import { UploadIcon } from 'lucide-react'

const PAGE_SIZE = 25
const DOWNLOADS_REFRESH_MS = 5000

function AdminCinemaPage() {
  const pagination = useCursorPagination()
  const downloadsPagination = useCursorPagination()
  const evictionsPagination = useCursorPagination()
  const [filter, setFilter] = React.useState<LibraryFilterKey>('all')
  const [query, setQuery] = React.useState('')

  const filesQuery = useQuery(
    CinemaService.method.listMediaFiles,
    {
      filter: LIBRARY_FILTERS[filter].value,
      query,
      pageSize: PAGE_SIZE,
      pageToken: pagination.pageToken,
    },
    // Keeps the table, and its search box, on screen while the next page or search loads.
    { placeholderData: (previous) => previous },
  )

  const sourcesQuery = useQuery(CinemaSourcesService.method.listSources, {})

  const jobsQuery = useQuery(
    CinemaSourcesService.method.listDownloadJobs,
    { pageSize: PAGE_SIZE, pageToken: downloadsPagination.pageToken },
    {
      placeholderData: (previous) => previous,
      refetchInterval: DOWNLOADS_REFRESH_MS,
    },
  )

  const storageQuery = useQuery(
    CinemaSourcesService.method.getLibraryStorage,
    {},
  )

  const qualityQuery = useQuery(
    CinemaSourcesService.method.getQualityPresets,
    {},
  )

  const evictionsQuery = useQuery(
    CinemaSourcesService.method.listEvictions,
    { pageSize: PAGE_SIZE, pageToken: evictionsPagination.pageToken },
    { placeholderData: (previous) => previous },
  )

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Cinema library"
        description="Upload movie and episode files to the shared library that every household with Cinema can watch."
        actions={
          <Button
            type="button"
            onClick={() => cinemaUploads.setManagerOpen(true)}
          >
            <UploadIcon data-icon="inline-start" />
            Upload files
          </Button>
        }
      />

      <LibraryFilesCard
        filter={filter}
        onFilterChange={(next) => {
          setFilter(next)
          pagination.reset()
        }}
        query={query}
        onQueryChange={(next) => {
          setQuery(next)
          pagination.reset()
        }}
        files={filesQuery.data?.files ?? []}
        isPending={filesQuery.isPending}
        errorMessage={
          filesQuery.error
            ? rpcErrorMessage(filesQuery.error, 'Could not load library files.')
            : undefined
        }
        hasPrevious={pagination.hasPrevious}
        nextPageToken={filesQuery.data?.nextPageToken ?? ''}
        onPrevious={pagination.goPrevious}
        onNext={pagination.goNext}
      />

      <SourcesCard
        sources={sourcesQuery.data?.sources ?? []}
        isPending={sourcesQuery.isPending}
        errorMessage={
          sourcesQuery.error
            ? rpcErrorMessage(sourcesQuery.error, 'Could not load sources.')
            : undefined
        }
      />

      <DownloadsCard
        jobs={jobsQuery.data?.jobs ?? []}
        isPending={jobsQuery.isPending}
        errorMessage={
          jobsQuery.error
            ? rpcErrorMessage(jobsQuery.error, 'Could not load downloads.')
            : undefined
        }
        hasPrevious={downloadsPagination.hasPrevious}
        nextPageToken={jobsQuery.data?.nextPageToken ?? ''}
        onPrevious={downloadsPagination.goPrevious}
        onNext={downloadsPagination.goNext}
      />

      <QualityCard
        presets={qualityQuery.data?.presets}
        isPending={qualityQuery.isPending}
        errorMessage={
          qualityQuery.error
            ? rpcErrorMessage(qualityQuery.error, 'Could not load quality.')
            : undefined
        }
      />

      <StorageCard
        storage={storageQuery.data?.storage}
        isPending={storageQuery.isPending}
        errorMessage={
          storageQuery.error
            ? rpcErrorMessage(storageQuery.error, 'Could not load storage.')
            : undefined
        }
      />

      <EvictionsCard
        evictions={evictionsQuery.data?.evictions ?? []}
        isPending={evictionsQuery.isPending}
        errorMessage={
          evictionsQuery.error
            ? rpcErrorMessage(evictionsQuery.error, 'Could not load evictions.')
            : undefined
        }
        hasPrevious={evictionsPagination.hasPrevious}
        nextPageToken={evictionsQuery.data?.nextPageToken ?? ''}
        onPrevious={evictionsPagination.goPrevious}
        onNext={evictionsPagination.goNext}
      />
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/cinema')({
  component: AdminCinemaPage,
})
