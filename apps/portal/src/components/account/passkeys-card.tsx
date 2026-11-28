import * as React from 'react'
import { mapAuthError, useAuthClient } from '@lumavault/ui/auth'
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
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Input } from '@lumavault/ui/components/ui/input'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { unwrap } from '#/lib/auth-result'
import { formatDate } from '#/lib/format'
import { KeyRoundIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'

const PASSKEYS_QUERY_KEY = ['auth', 'passkeys'] as const

export function PasskeysCard() {
  const queryClient = useQueryClient()
  const authClient = useAuthClient()

  const passkeysQuery = useQuery({
    queryKey: PASSKEYS_QUERY_KEY,
    queryFn: async () =>
      unwrap(await authClient.passkey.listUserPasskeys()) ?? [],
  })

  const addPasskeyMutation = useMutation({
    mutationFn: async (input?: { name?: string }) =>
      unwrap(await authClient.passkey.addPasskey(input)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PASSKEYS_QUERY_KEY })
    },
  })

  const deletePasskeyMutation = useMutation({
    mutationFn: async (input: { id: string }) =>
      unwrap(await authClient.passkey.deletePasskey(input)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PASSKEYS_QUERY_KEY })
    },
  })

  const [passkeyName, setPasskeyName] = React.useState('')
  const [deleteTarget, setDeleteTarget] = React.useState<{
    id: string
    name?: string | null
  } | null>(null)

  const passkeys = passkeysQuery.data ?? []
  const error =
    addPasskeyMutation.error ??
    deletePasskeyMutation.error ??
    passkeysQuery.error
  const errorMessage = error ? mapAuthError(error) : null

  function handleAddPasskey(event: React.FormEvent) {
    event.preventDefault()
    deletePasskeyMutation.reset()
    const name = passkeyName.trim()
    addPasskeyMutation.mutate(name ? { name } : undefined, {
      onSuccess: () => {
        setPasskeyName('')
        toast.success('Passkey registered.')
      },
    })
  }

  function handleConfirmDeletePasskey() {
    if (!deleteTarget) return
    addPasskeyMutation.reset()
    deletePasskeyMutation.mutate(
      { id: deleteTarget.id },
      {
        onSuccess: () => toast.success('Passkey removed.'),
        onSettled: () => setDeleteTarget(null),
      },
    )
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Passkeys</CardTitle>
          <CardDescription>
            Sign in quickly with Touch ID, Face ID, or a security key.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {errorMessage ? (
            <StatusAlert variant="destructive" description={errorMessage} />
          ) : null}

          <form
            onSubmit={handleAddPasskey}
            className="flex flex-wrap items-end gap-2"
          >
            <FormField
              id="passkey-name"
              label="Device label (optional)"
              className="min-w-48 flex-1"
            >
              <Input
                id="passkey-name"
                placeholder="For example, MacBook Pro"
                value={passkeyName}
                onChange={(e) => setPasskeyName(e.target.value)}
                disabled={addPasskeyMutation.isPending}
              />
            </FormField>
            <LoadingButton
              type="submit"
              loading={addPasskeyMutation.isPending}
              icon={<PlusIcon data-icon="inline-start" />}
            >
              Add passkey
            </LoadingButton>
          </form>

          {passkeysQuery.isPending ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : passkeys.length === 0 ? (
            <EmptyState
              icon={<KeyRoundIcon />}
              title="No passkeys registered"
              description="Add a passkey on this device for passwordless sign-in."
            />
          ) : (
            <div className="flex flex-col divide-y rounded-md border">
              {passkeys.map((pk) => (
                <div
                  key={pk.id}
                  className="flex items-center justify-between gap-2 px-3 py-2.5 text-sm"
                >
                  <div className="flex flex-col">
                    <span className="font-medium">
                      {pk.name || 'Unnamed passkey'}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      Added {formatDate(pk.createdAt, 'Recently added')}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteTarget(pk)}
                    aria-label={`Delete ${pk.name || 'passkey'}`}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        title="Delete passkey?"
        description={`Remove ${deleteTarget?.name || 'this passkey'} from your account? You will no longer be able to sign in with it.`}
        confirmLabel="Delete"
        confirmVariant="destructive"
        isPending={deletePasskeyMutation.isPending}
        onConfirm={handleConfirmDeletePasskey}
      />
    </>
  )
}
