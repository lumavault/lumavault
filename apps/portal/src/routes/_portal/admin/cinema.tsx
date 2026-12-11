import * as React from 'react'
import {
  CinemaService,
  MediaFileFilter,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useCursorPagination } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { ShortcutButton } from '@lumavault/ui/components/ui/custom/shortcut-button'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { CinemaStatStrip } from '#/components/admin/cinema/cinema-stat-strip'
import {
  CINEMA_SHORTCUTS,
  type LibraryTabKey,
} from '#/components/admin/cinema/constants'
import { LibraryFilesCard } from '#/components/admin/cinema/library-files-card'
import { DownloadsCard } from '#/components/admin/cinema/sources/downloads-card'
import { EvictionsCard } from '#/components/admin/cinema/sources/evictions-card'
import { QualityCard } from '#/components/admin/cinema/sources/quality-card'
import { SourcesCard } from '#/components/admin/cinema/sources/sources-card'
import { StorageCard } from '#/components/admin/cinema/sources/storage-card'
import { cinemaUploads } from '#/components/admin/cinema/upload-queue'
import { rpcErrorMessage } from '#/lib/format'
import { FilmIcon, UploadIcon } from 'lucide-react'

const PAGE_SIZE = 25
const DOWNLOADS_REFRESH_MS = 5000

function AdminCinemaPage() {
  const pagination = useCursorPagination()
  const downloadsPagination = useCursorPagination()
  const evictionsPagination = useCursorPagination()
  const [tab, setTab] = React.useState<LibraryTabKey>('movies')
  const [query, setQuery] = React.useState('')

  const moviesQuery = useQuery(
    CinemaService.method.listMediaFiles,
    {
      filter: MediaFileFilter.MOVIES,
      query,
      pageSize: PAGE_SIZE,
      pageToken: pagination.pageToken,
    },
    {
      enabled: tab === 'movies',
      // Keeps the list, and its search box, on screen while the next page or search loads.
      placeholderData: (previous) => previous,
    },
  )

  const seriesQuery = useQuery(
    CinemaService.method.listSeries,
    {
      query,
      pageSize: PAGE_SIZE,
      pageToken: pagination.pageToken,
    },
    {
      enabled: tab === 'series',
      placeholderData: (previous) => previous,
    },
  )

  const unmatchedQuery = useQuery(
    CinemaService.method.listMediaFiles,
    {
      filter: MediaFileFilter.UNMATCHED,
      query,
      pageSize: PAGE_SIZE,
      pageToken: pagination.pageToken,
    },
    {
      enabled: tab === 'unmatched',
      placeholderData: (previous) => previous,
    },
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

  // The header counts live work from the newest jobs whichever history page is open.
  // On the first page it shares the history query's cache entry and fetches.
  const latestJobsQuery = useQuery(
    CinemaSourcesService.method.listDownloadJobs,
    { pageSize: PAGE_SIZE, pageToken: '' },
    { refetchInterval: DOWNLOADS_REFRESH_MS },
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

  const activeLibraryQuery =
    tab === 'series'
      ? seriesQuery
      : tab === 'unmatched'
        ? unmatchedQuery
        : moviesQuery
  const activeFiles =
    tab === 'unmatched'
      ? (unmatchedQuery.data?.files ?? [])
      : (moviesQuery.data?.files ?? [])
  const activeNextPageToken =
    tab === 'series'
      ? (seriesQuery.data?.nextPageToken ?? '')
      : tab === 'unmatched'
        ? (unmatchedQuery.data?.nextPageToken ?? '')
        : (moviesQuery.data?.nextPageToken ?? '')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4">
        <PageHeader
          icon={FilmIcon}
          title="Cinema library"
          description="Upload movie and episode files to the shared library that every household with Cinema can watch."
          actions={
            <ShortcutButton
              shortcut={{
                id: 'admin.cinema.upload',
                label: 'Upload files to the Cinema library',
                keys: CINEMA_SHORTCUTS.upload,
                icon: UploadIcon,
                keywords: ['add', 'movie', 'episode', 'video'],
              }}
              onClick={() => cinemaUploads.setManagerOpen(true)}
            >
              <UploadIcon data-icon="inline-start" />
              Upload files
            </ShortcutButton>
          }
        />

        <CinemaStatStrip
          storage={storageQuery.data?.storage}
          jobs={latestJobsQuery.data?.jobs}
          jobsPartial={(latestJobsQuery.data?.nextPageToken ?? '') !== ''}
          sources={sourcesQuery.data?.sources}
          isPending={
            storageQuery.isPending ||
            latestJobsQuery.isPending ||
            sourcesQuery.isPending
          }
        />
      </div>

      <LibraryFilesCard
        tab={tab}
        onTabChange={(next) => {
          setTab(next)
          setQuery('')
          pagination.reset()
        }}
        query={query}
        onQueryChange={(next) => {
          setQuery(next)
          pagination.reset()
        }}
        files={activeFiles}
        series={seriesQuery.data?.series ?? []}
        isPending={activeLibraryQuery.isPending}
        errorMessage={
          activeLibraryQuery.error
            ? rpcErrorMessage(
                activeLibraryQuery.error,
                'Could not load library files.',
              )
            : undefined
        }
        hasPrevious={pagination.hasPrevious}
        nextPageToken={activeNextPageToken}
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
