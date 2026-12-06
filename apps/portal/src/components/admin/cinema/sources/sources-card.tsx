import * as React from 'react'
import {
  CinemaSourcesService,
  type Source,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { ShortcutButton } from '@lumavault/ui/components/ui/custom/shortcut-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { DataTable } from '@lumavault/ui/data-table'
import {
  createConnectQueryKey,
  useMutation,
  useQueryClient,
} from '@lumavault/ui/rpc'
import { CINEMA_SHORTCUTS } from '#/components/admin/cinema/constants'
import { AddSourceDialog } from '#/components/admin/cinema/sources/add-source-dialog'
import { RemoveSourceDialog } from '#/components/admin/cinema/sources/remove-source-dialog'
import {
  createSourcesColumns,
  SOURCES_HIDDEN_COLUMNS,
} from '#/components/admin/cinema/sources/sources-columns'
import { rpcErrorMessage } from '#/lib/format'
import { PlugIcon, PlusIcon } from 'lucide-react'
import { toast } from 'sonner'

interface SourcesCardProps {
  sources: Source[]
  isPending: boolean
  errorMessage: string | undefined
}

export function SourcesCard({
  sources,
  isPending,
  errorMessage,
}: SourcesCardProps) {
  const queryClient = useQueryClient()
  const [addOpen, setAddOpen] = React.useState(false)
  const [removeSource, setRemoveSource] = React.useState<Source | null>(null)

  function refreshSources() {
    void queryClient.invalidateQueries({
      queryKey: createConnectQueryKey({
        schema: CinemaSourcesService.method.listSources,
        cardinality: 'finite',
      }),
    })
  }

  const setEnabled = useMutation(CinemaSourcesService.method.setSourceEnabled, {
    onSuccess: refreshSources,
    onError: (err, req) =>
      toast.error(
        req.enabled
          ? 'Could not enable the source.'
          : 'Could not disable the source.',
        { description: rpcErrorMessage(err, 'The change failed.') },
      ),
  })

  const { mutate: toggleSource, isPending: isToggling } = setEnabled
  const columns = React.useMemo(
    () =>
      createSourcesColumns({
        onToggle: (source, enabled) =>
          toggleSource({ sourceId: source.id, enabled }),
        onRemove: setRemoveSource,
        isToggling,
      }),
    [toggleSource, isToggling],
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sources</CardTitle>
        <CardDescription>
          Add-ons that tell Cinema where a title can be found, so viewers can
          request titles that are not in the library yet.
        </CardDescription>
        <CardAction>
          <ShortcutButton
            shortcut={{
              id: 'admin.cinema.sources.add',
              label: 'Add source',
              keys: CINEMA_SHORTCUTS.addSource,
              icon: PlusIcon,
              keywords: ['manifest', 'add-on', 'addon', 'new source'],
            }}
            size="sm"
            onClick={() => setAddOpen(true)}
          >
            <PlusIcon data-icon="inline-start" />
            Add source
          </ShortcutButton>
        </CardAction>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : errorMessage ? (
          <StatusAlert variant="destructive" description={errorMessage} />
        ) : (
          <DataTable
            title="Sources"
            rowNoun={{ singular: 'source', plural: 'sources' }}
            columns={columns}
            data={sources}
            getRowId={(row) => row.id}
            initialColumnVisibility={SOURCES_HIDDEN_COLUMNS}
            emptyState={
              <EmptyState
                icon={<PlugIcon />}
                title="No sources yet."
                description="Add a source add-on by its manifest link so viewers can request titles."
              />
            }
          />
        )}
      </CardContent>
      <AddSourceDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onAdded={refreshSources}
      />
      <RemoveSourceDialog
        source={removeSource}
        onRemoved={refreshSources}
        onClose={() => setRemoveSource(null)}
      />
    </Card>
  )
}
