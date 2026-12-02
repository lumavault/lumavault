import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import { LumaVaultClient } from '@lumavault/sdk'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { useCursorPagination } from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import {
  createConnectQueryKey,
  useQuery,
  useQueryClient,
  useTransport,
} from '@lumavault/ui/rpc'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import {
  LIBRARY_FILTERS,
  LibraryFilesCard,
  type LibraryFilterKey,
} from '#/components/admin/cinema/library-files-card'
import { SourcesCard } from '#/components/admin/cinema/sources/sources-card'
import { UploadDialog } from '#/components/admin/cinema/upload-dialog'
import {
  cinemaUploads,
  useCinemaUploads,
  type UploadDeps,
} from '#/components/admin/cinema/upload-queue'
import { portalConfig } from '#/config'
import { rpcErrorMessage } from '#/lib/format'
import { UploadIcon } from 'lucide-react'

const PAGE_SIZE = 25

interface CinemaSearch {
  uploads?: boolean
}

function AdminCinemaPage() {
  const { uploads: dialogOpen } = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const transport = useTransport()
  const queryClient = useQueryClient()
  const pagination = useCursorPagination()
  const uploads = useCinemaUploads()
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

  const deps = React.useMemo<UploadDeps>(
    () => ({
      iam: createClient(IamService, transport),
      cinema: createClient(CinemaService, transport),
      storage: new LumaVaultClient({ baseUrl: portalConfig.gatewayUrl }),
      onAdded: () =>
        void queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaService.method.listMediaFiles,
            cardinality: 'finite',
          }),
        }),
      openManager: () =>
        void router.navigate({
          to: '/admin/cinema',
          search: { uploads: true },
          resetScroll: false,
        }),
    }),
    [transport, queryClient, router],
  )

  function setDialogOpen(open: boolean) {
    void navigate({
      search: open ? { uploads: true } : {},
      replace: true,
      resetScroll: false,
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Cinema library"
        description="Upload movie and episode files to the shared library that every household with Cinema can watch."
        actions={
          <Button type="button" onClick={() => setDialogOpen(true)}>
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

      <UploadDialog
        open={dialogOpen === true}
        onOpenChange={setDialogOpen}
        uploads={uploads}
        onFiles={(picked) => cinemaUploads.enqueue(picked, deps)}
        onRemoveQueued={(id) => cinemaUploads.remove(id)}
        onStopCurrent={() => cinemaUploads.abortCurrent()}
      />
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/cinema')({
  validateSearch: (search: Record<string, unknown>): CinemaSearch =>
    search.uploads === true ? { uploads: true } : {},
  component: AdminCinemaPage,
})
