import * as React from 'react'
import {
  IamService,
  type ApiKey,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { ShortcutButton } from '@lumavault/ui/components/ui/custom/shortcut-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { DataTable } from '@lumavault/ui/data-table'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import {
  API_KEYS_INITIAL_VISIBILITY,
  createApiKeysColumns,
} from '#/components/admin/api-keys/api-keys-columns'
import { ApiKeysStats } from '#/components/admin/api-keys/api-keys-stats'
import { CreateApiKeyDialog } from '#/components/admin/api-keys/create-api-key-dialog'
import { CreatedApiKeyDialog } from '#/components/admin/api-keys/created-api-key-dialog'
import { RefreshButton } from '#/components/admin/refresh-button'
import { TableSkeleton } from '#/components/admin/table-skeleton'
import { rpcErrorMessage } from '#/lib/format'
import { KeyRoundIcon, PlusIcon } from 'lucide-react'
import { toast } from 'sonner'

function AdminApiKeysPage() {
  const keysQuery = useQuery(IamService.method.listApiKeys)
  const revokeKey = useMutation(IamService.method.revokeApiKey)

  const [createOpen, setCreateOpen] = React.useState(false)
  const [createdKey, setCreatedKey] = React.useState<string | null>(null)
  const [revokeTarget, setRevokeTarget] = React.useState<ApiKey | null>(null)

  async function handleCreated(key: string) {
    setCreateOpen(false)
    setCreatedKey(key)
    await keysQuery.refetch()
  }

  async function handleConfirmRevoke() {
    if (!revokeTarget) return
    try {
      await revokeKey.mutateAsync({ apiKeyId: revokeTarget.id })
      setRevokeTarget(null)
      await keysQuery.refetch()
      toast.success('API key revoked.')
    } catch (err) {
      setRevokeTarget(null)
      toast.error(rpcErrorMessage(err, 'Could not revoke API key.'))
    }
  }

  const keys = React.useMemo(
    () => keysQuery.data?.apiKeys ?? [],
    [keysQuery.data?.apiKeys],
  )

  const columns = React.useMemo(
    () => createApiKeysColumns({ onRevoke: setRevokeTarget }),
    [],
  )

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={KeyRoundIcon}
        title="API keys"
        description="Long-lived keys that let tools such as Cinema ingest and the downloader sign in."
        actions={
          <>
            <RefreshButton
              id="admin.api-keys.refresh"
              label="Refresh API keys"
              isFetching={keysQuery.isFetching}
              onRefresh={() => void keysQuery.refetch()}
            />
            <ShortcutButton
              shortcut={{
                id: 'admin.api-keys.create',
                label: 'New API key',
                keys: 'c',
                icon: KeyRoundIcon,
                keywords: ['api', 'key', 'token', 'create'],
              }}
              onClick={() => setCreateOpen(true)}
            >
              <PlusIcon data-icon="inline-start" />
              New API key
            </ShortcutButton>
          </>
        }
      />

      {keysQuery.isSuccess ? <ApiKeysStats keys={keys} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>Keys</CardTitle>
          <CardDescription>
            Every key on this server. Each one acts as the Super-Admin who
            created it. A downloader key can only reach what the downloader
            needs.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {keysQuery.isPending ? (
            <TableSkeleton columns={7} />
          ) : keysQuery.error ? (
            <StatusAlert
              variant="destructive"
              description={rpcErrorMessage(
                keysQuery.error,
                'Could not load API keys.',
              )}
            />
          ) : (
            <DataTable
              title="API keys"
              rowNoun={{ singular: 'key', plural: 'keys' }}
              columns={columns}
              data={keys}
              getRowId={(row) => row.id}
              initialColumnVisibility={API_KEYS_INITIAL_VISIBILITY}
              emptyState={
                <EmptyState
                  icon={<KeyRoundIcon />}
                  title="No API keys"
                  description="Create a key to let a tool sign in without a session token."
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCreateOpen(true)}
                  >
                    <PlusIcon data-icon="inline-start" />
                    Create a key
                  </Button>
                </EmptyState>
              }
            />
          )}
        </CardContent>
      </Card>

      <CreateApiKeyDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={handleCreated}
      />

      <CreatedApiKeyDialog
        apiKey={createdKey}
        onClose={() => setCreatedKey(null)}
      />

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null)
        }}
        title="Revoke API key?"
        description={`Tools using ${revokeTarget?.name ?? ''} (lvk_${revokeTarget?.shortId ?? ''}) will stop working immediately.`}
        confirmLabel="Revoke key"
        confirmVariant="destructive"
        isPending={revokeKey.isPending}
        onConfirm={() => void handleConfirmRevoke()}
      />
    </div>
  )
}

export const Route = createFileRoute('/_portal/admin/api-keys')({
  component: AdminApiKeysPage,
})
