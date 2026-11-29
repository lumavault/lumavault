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
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useAppForm } from '@lumavault/ui/form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { unwrap } from '#/lib/auth-result'
import { formatDate } from '#/lib/format'
import { KeyRoundIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'

const PASSKEYS_QUERY_KEY = ['auth', 'passkeys'] as const

const addPasskeySchema = z.object({
  name: z.string().trim().min(1, 'Enter a name for this passkey.'),
})

export function PasskeysCard() {
  const queryClient = useQueryClient()
  const authClient = useAuthClient()

  const passkeysQuery = useQuery({
    queryKey: PASSKEYS_QUERY_KEY,
    queryFn: async () =>
      unwrap(await authClient.passkey.listUserPasskeys()) ?? [],
  })

  const addPasskeyMutation = useMutation({
    mutationFn: async (input: { name: string }) =>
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

  const [deleteTarget, setDeleteTarget] = React.useState<{
    id: string
    name?: string | null
  } | null>(null)

  const form = useAppForm({
    defaultValues: { name: '' },
    validators: {
      onSubmit: addPasskeySchema,
    },
    onSubmitInvalid: () => {
      addPasskeyMutation.reset()
      deletePasskeyMutation.reset()
    },
    onSubmit: async ({ value }) => {
      deletePasskeyMutation.reset()
      try {
        await addPasskeyMutation.mutateAsync({ name: value.name.trim() })
        form.reset()
        toast.success('Passkey registered.')
      } catch {
        // Error state is rendered from addPasskeyMutation.error.
      }
    },
  })

  const passkeys = passkeysQuery.data ?? []
  const error =
    addPasskeyMutation.error ??
    deletePasskeyMutation.error ??
    passkeysQuery.error
  const errorMessage = error ? mapAuthError(error) : null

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
            onSubmit={(e) => {
              e.preventDefault()
              void form.handleSubmit()
            }}
            noValidate
          >
            <form.AppForm>
              <FieldGroup>
                <form.AppField name="name">
                  {(field) => (
                    <field.TextField
                      label="Passkey name"
                      placeholder="For example, MacBook Pro"
                      disabled={addPasskeyMutation.isPending}
                      action={
                        <form.SubmitButton
                          loading={addPasskeyMutation.isPending}
                          icon={<PlusIcon data-icon="inline-start" />}
                        >
                          Add passkey
                        </form.SubmitButton>
                      }
                    />
                  )}
                </form.AppField>
              </FieldGroup>
            </form.AppForm>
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
