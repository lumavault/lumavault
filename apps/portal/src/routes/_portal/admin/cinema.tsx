import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import { LumaVaultClient } from '@lumavault/sdk'
import {
  CinemaService,
  MediaFileFilter,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import {
  CursorPagination,
  useCursorPagination,
} from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@lumavault/ui/components/ui/tabs'
import {
  createConnectQueryKey,
  useQuery,
  useQueryClient,
  useTransport,
} from '@lumavault/ui/rpc'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { portalConfig } from '#/config'
import { rpcErrorMessage } from '#/lib/format'
import { FilmIcon, UploadIcon } from 'lucide-react'

import { MediaFilesTable } from './-media-files-table'
import { UploadDialog } from './-upload-dialog'
import {
  cinemaUploads,
  useCinemaUploads,
  type UploadDeps,
} from './-upload-queue'

const PAGE_SIZE = 25

const FILTERS = {
  all: { value: MediaFileFilter.ALL, empty: 'No files in the library yet.' },
  matched: { value: MediaFileFilter.MATCHED, empty: 'No matched files.' },
  unmatched: { value: MediaFileFilter.UNMATCHED, empty: 'No unmatched files.' },
} as const

type FilterKey = keyof typeof FILTERS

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
  const [filter, setFilter] = React.useState<FilterKey>('all')

  const filesQuery = useQuery(CinemaService.method.listMediaFiles, {
    filter: FILTERS[filter].value,
    pageSize: PAGE_SIZE,
    pageToken: pagination.pageToken,
  })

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
        }),
    }),
    [transport, queryClient, router],
  )

  function setDialogOpen(open: boolean) {
    void navigate({ search: open ? { uploads: true } : {}, replace: true })
  }

  const files = filesQuery.data?.files ?? []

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
            onValueChange={(value) => {
              setFilter(value as FilterKey)
              pagination.reset()
            }}
          >
            <TabsList>
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="matched">Matched</TabsTrigger>
              <TabsTrigger value="unmatched">Unmatched</TabsTrigger>
            </TabsList>
          </Tabs>

          {filesQuery.isPending ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : filesQuery.error ? (
            <StatusAlert
              variant="destructive"
              description={rpcErrorMessage(
                filesQuery.error,
                'Could not load library files.',
              )}
            />
          ) : files.length === 0 ? (
            <EmptyState icon={<FilmIcon />} title={FILTERS[filter].empty} />
          ) : (
            <MediaFilesTable files={files} />
          )}
          <CursorPagination
            hasPrevious={pagination.hasPrevious}
            nextPageToken={filesQuery.data?.nextPageToken ?? ''}
            onPrevious={pagination.goPrevious}
            onNext={pagination.goNext}
          />
        </CardContent>
      </Card>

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
