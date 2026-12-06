import * as React from 'react'
import {
  CinemaSourcesService,
  type LibraryStorage,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { ShortcutButton } from '@lumavault/ui/components/ui/custom/shortcut-button'
import { StackedBar } from '@lumavault/ui/components/ui/custom/stacked-bar'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { createConnectQueryKey, useQueryClient } from '@lumavault/ui/rpc'
import { CINEMA_SHORTCUTS } from '#/components/admin/cinema/constants'
import { EditStorageCapDialog } from '#/components/admin/cinema/sources/edit-storage-cap-dialog'
import { PencilIcon } from 'lucide-react'

interface StorageCardProps {
  storage: LibraryStorage | undefined
  isPending: boolean
  errorMessage: string | undefined
}

export function StorageCard({
  storage,
  isPending,
  errorMessage,
}: StorageCardProps) {
  const queryClient = useQueryClient()
  const [editOpen, setEditOpen] = React.useState(false)

  function refreshStorage() {
    void queryClient.invalidateQueries({
      queryKey: createConnectQueryKey({
        schema: CinemaSourcesService.method.getLibraryStorage,
        cardinality: 'finite',
      }),
    })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Storage</CardTitle>
        <CardDescription>
          Space the shared library uses, against its cap. Usage counts stored
          files plus hand uploads and downloads still in flight.
        </CardDescription>
        <CardAction>
          <ShortcutButton
            shortcut={{
              id: 'admin.cinema.storage.edit-cap',
              label: 'Edit storage cap',
              keys: CINEMA_SHORTCUTS.editStorageCap,
              icon: PencilIcon,
              keywords: ['storage', 'quota', 'limit', 'space'],
            }}
            size="sm"
            variant="outline"
            disabled={!storage}
            onClick={() => setEditOpen(true)}
          >
            <PencilIcon data-icon="inline-start" />
            Edit cap
          </ShortcutButton>
        </CardAction>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <Skeleton className="h-10 w-full" />
        ) : errorMessage ? (
          <StatusAlert variant="destructive" description={errorMessage} />
        ) : storage ? (
          <StorageUsage storage={storage} />
        ) : null}
      </CardContent>
      <EditStorageCapDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        capBytes={storage?.capBytes}
        onSaved={refreshStorage}
      />
    </Card>
  )
}

function StorageUsage({ storage }: { storage: LibraryStorage }) {
  const { capBytes } = storage
  const usedBytes =
    storage.storedBytes +
    storage.handUploadsInFlightBytes +
    storage.downloadsInFlightBytes
  const isOverCap = capBytes !== undefined && usedBytes >= capBytes
  // With no cap the bar shows each part's share of usage.
  const max = capBytes ?? usedBytes

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="lv-num">
          {capBytes === undefined
            ? `${formatBytes(usedBytes)} used`
            : `${formatBytes(usedBytes)} of ${formatBytes(capBytes)} used`}
        </span>
        {capBytes === undefined ? (
          <Badge variant="secondary">No cap</Badge>
        ) : isOverCap ? (
          <Badge variant="destructive">Full</Badge>
        ) : (
          <Badge variant="secondary" className="lv-num">
            {Number((usedBytes * 100n) / capBytes)}% used
          </Badge>
        )}
      </div>
      <StackedBar
        aria-label="Library usage"
        max={max}
        formatValue={formatBytes}
        segments={[
          { label: 'Stored', value: storage.storedBytes },
          {
            label: 'Hand uploads in flight',
            value: storage.handUploadsInFlightBytes,
          },
          {
            label: 'Downloads in flight',
            value: storage.downloadsInFlightBytes,
          },
        ]}
      />
    </div>
  )
}
