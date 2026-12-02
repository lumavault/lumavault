import * as React from 'react'
import {
  CinemaSourcesService,
  type Source,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { Checkbox } from '@lumavault/ui/components/ui/checkbox'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumavault/ui/components/ui/table'
import {
  createConnectQueryKey,
  useMutation,
  useQueryClient,
} from '@lumavault/ui/rpc'
import { AddSourceDialog } from '#/components/admin/cinema/sources/add-source-dialog'
import { RemoveSourceDialog } from '#/components/admin/cinema/sources/remove-source-dialog'
import { rpcErrorMessage } from '#/lib/format'
import { PlugIcon, PlusIcon, Trash2Icon } from 'lucide-react'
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

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sources</CardTitle>
        <CardDescription>
          Add-ons that tell Cinema where a title can be found, so viewers can
          request titles that are not in the library yet.
        </CardDescription>
        <CardAction>
          <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
            <PlusIcon data-icon="inline-start" />
            Add source
          </Button>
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
        ) : sources.length === 0 ? (
          <EmptyState icon={<PlugIcon />} title="No sources yet." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Manifest link</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last error</TableHead>
                <TableHead>Enabled</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sources.map((source) => (
                <TableRow key={source.id}>
                  <TableCell className="font-medium">{source.name}</TableCell>
                  <TableCell className="max-w-64 truncate text-muted-foreground">
                    {source.manifestUrl}
                  </TableCell>
                  <TableCell>
                    <Badge variant={source.enabled ? 'secondary' : 'outline'}>
                      {source.enabled ? 'Enabled' : 'Disabled'}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal text-destructive">
                    {source.lastError || (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Checkbox
                      aria-label={`Enable ${source.name}`}
                      checked={source.enabled}
                      disabled={setEnabled.isPending}
                      onCheckedChange={(checked) =>
                        setEnabled.mutate({
                          sourceId: source.id,
                          enabled: checked,
                        })
                      }
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${source.name}`}
                      onClick={() => setRemoveSource(source)}
                    >
                      <Trash2Icon />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
