import * as React from 'react'
import {
  CatalogKind,
  CinemaService,
  MediaFileFilter,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useCursorPagination } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@lumavault/ui/components/ui/tabs'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { CinemaStatStrip } from '#/components/admin/cinema/cinema-stat-strip'
import {
  CINEMA_SECTIONS,
  cinemaSectionFromSearch,
  type CinemaSectionKey,
  type LibraryTabKey,
} from '#/components/admin/cinema/constants'
import { LibraryFilesCard } from '#/components/admin/cinema/library-files-card'
import { DOWNLOADS_REFRESH_MS } from '#/components/admin/cinema/sources/constants'
import { CopiesCard } from '#/components/admin/cinema/sources/copies-card'
import { DownloadsCard } from '#/components/admin/cinema/sources/downloads-card'
import { EvictionsCard } from '#/components/admin/cinema/sources/evictions-card'
import { QualityCard } from '#/components/admin/cinema/sources/quality-card'
import { SourcesCard } from '#/components/admin/cinema/sources/sources-card'
import { StorageCard } from '#/components/admin/cinema/sources/storage-card'
import { useActiveDownloadJobs } from '#/components/admin/cinema/sources/use-active-download-jobs'
import { rpcErrorMessage } from '#/lib/format'
import { FilmIcon } from 'lucide-react'

const PAGE_SIZE = 25

function AdminCinemaPage() {
  const { tab: section } = Route.useSearch()
  const navigate = Route.useNavigate()
  const pagination = useCursorPagination()
  const downloadsPagination = useCursorPagination()
  const evictionsPagination = useCursorPagination()
  const [tab, setTab] = React.useState<LibraryTabKey>('movies')
  const [query, setQuery] = React.useState('')
  const [downloadsSearch, setDownloadsSearch] = React.useState('')
  const [evictionsSearch, setEvictionsSearch] = React.useState('')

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
    CinemaService.method.listTitles,
    {
      query,
      kind: CatalogKind.SERIES,
      pageSize: PAGE_SIZE,
      pageToken: pagination.pageToken,
    },
    {
      enabled: tab === 'series',
      placeholderData: (previous) => previous,
    },
  )

  const librarySeries = React.useMemo(
    () =>
      (seriesQuery.data?.items ?? []).flatMap(({ item }) =>
        item.case === 'series' ? [item.value] : [],
      ),
    [seriesQuery.data],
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
    {
      query: downloadsSearch,
      pageSize: PAGE_SIZE,
      pageToken: downloadsPagination.pageToken,
    },
    {
      // The history page refreshes every few seconds, so it loads only while its tab is open.
      enabled: section === 'downloads',
      placeholderData: (previous) => previous,
      refetchInterval: DOWNLOADS_REFRESH_MS,
    },
  )

  const activeJobs = useActiveDownloadJobs()

  const storageQuery = useQuery(
    CinemaSourcesService.method.getLibraryStorage,
    {},
  )

  const copyStatsQuery = useQuery(
    CinemaSourcesService.method.getCopyStats,
    {},
    // Counting reads every library file, so it runs only for the tab that shows it, and again
    // on each visit, since files may have been deleted in the Library tab.
    { enabled: section === 'settings', staleTime: 0 },
  )

  const qualityQuery = useQuery(
    CinemaSourcesService.method.getQualityPresets,
    {},
  )

  const evictionsQuery = useQuery(
    CinemaSourcesService.method.listEvictions,
    {
      query: evictionsSearch,
      pageSize: PAGE_SIZE,
      pageToken: evictionsPagination.pageToken,
    },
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
          description="The shared library that every household with Cinema can watch."
        />

        <CinemaStatStrip
          storage={storageQuery.data?.storage}
          jobs={activeJobs.jobs}
          jobsPartial={activeJobs.partial}
          sources={sourcesQuery.data?.sources}
          isPending={
            storageQuery.isPending ||
            activeJobs.isPending ||
            sourcesQuery.isPending
          }
        />
      </div>

      <Tabs
        value={section}
        onValueChange={(next) =>
          void navigate({
            search: { tab: next as CinemaSectionKey },
            replace: true,
          })
        }
        className="gap-6"
      >
        <TabsList aria-label="Cinema library sections">
          {CINEMA_SECTIONS.map(({ value, label, icon: Icon }) => (
            <TabsTrigger key={value} value={value}>
              <Icon data-icon="inline-start" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="library">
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
            series={librarySeries}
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
        </TabsContent>

        <TabsContent value="downloads">
          <DownloadsCard
            jobs={jobsQuery.data?.jobs ?? []}
            activeJobs={activeJobs.jobs ?? []}
            isPending={activeJobs.isPending}
            historyIsPending={jobsQuery.isPending}
            errorMessage={
              activeJobs.error
                ? rpcErrorMessage(activeJobs.error, 'Could not load downloads.')
                : undefined
            }
            historyErrorMessage={
              jobsQuery.error
                ? rpcErrorMessage(
                    jobsQuery.error,
                    'Could not load download history.',
                  )
                : undefined
            }
            query={downloadsSearch}
            onQueryChange={(next) => {
              setDownloadsSearch(next)
              downloadsPagination.reset()
            }}
            hasPrevious={downloadsPagination.hasPrevious}
            nextPageToken={jobsQuery.data?.nextPageToken ?? ''}
            onPrevious={downloadsPagination.goPrevious}
            onNext={downloadsPagination.goNext}
          />
        </TabsContent>

        <TabsContent value="settings" className="flex flex-col gap-6">
          <SourcesCard
            sources={sourcesQuery.data?.sources ?? []}
            isPending={sourcesQuery.isPending}
            errorMessage={
              sourcesQuery.error
                ? rpcErrorMessage(sourcesQuery.error, 'Could not load sources.')
                : undefined
            }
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

          <CopiesCard
            stats={copyStatsQuery.data}
            isPending={copyStatsQuery.isPending}
            errorMessage={
              copyStatsQuery.error
                ? rpcErrorMessage(
                    copyStatsQuery.error,
                    'Could not load copies.',
                  )
                : undefined
            }
          />
        </TabsContent>

        <TabsContent value="evictions">
          <EvictionsCard
            evictions={evictionsQuery.data?.evictions ?? []}
            isPending={evictionsQuery.isPending}
            errorMessage={
              evictionsQuery.error
                ? rpcErrorMessage(
                    evictionsQuery.error,
                    'Could not load evictions.',
                  )
                : undefined
            }
            query={evictionsSearch}
            onQueryChange={(next) => {
              setEvictionsSearch(next)
              evictionsPagination.reset()
            }}
            hasPrevious={evictionsPagination.hasPrevious}
            nextPageToken={evictionsQuery.data?.nextPageToken ?? ''}
            onPrevious={evictionsPagination.goPrevious}
            onNext={evictionsPagination.goNext}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/cinema')({
  validateSearch: (search: Record<string, unknown>) => ({
    tab: cinemaSectionFromSearch(search.tab),
  }),
  component: AdminCinemaPage,
})
