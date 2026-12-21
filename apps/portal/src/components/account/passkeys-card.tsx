import * as React from 'react'
import { mapAuthError, useAuthClient } from '@lumavault/ui/auth'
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
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { ShortcutKeys } from '@lumavault/ui/components/ui/custom/shortcut-keys'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useAppForm } from '@lumavault/ui/form'
import { useShortcutAction } from '@lumavault/ui/shortcuts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { unwrap } from '#/lib/auth-result'
import { formatDate } from '#/lib/format'
import {
  CloudIcon,
  FingerprintIcon,
  KeyRoundIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'

const PASSKEYS_QUERY_KEY = ['auth', 'passkeys'] as const
const ADD_PASSKEY_KEYS = 'c'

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
  const nameRef = React.useRef<HTMLInputElement>(null)

  // Registration needs a name first, so the key jumps to the name field rather than starting it.
  useShortcutAction({
    id: 'account.passkey.add',
    label: 'Add passkey',
    group: 'Actions',
    keys: ADD_PASSKEY_KEYS,
    icon: FingerprintIcon,
    keywords: ['passkey', 'touch id', 'face id', 'security key', 'webauthn'],
    run: () => nameRef.current?.focus(),
  })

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
          <CardAction
            aria-hidden="true"
            className="hidden items-center gap-1.5 text-[0.625rem] text-muted-foreground sm:flex"
          >
            Add
            <ShortcutKeys keys={ADD_PASSKEY_KEYS} />
          </CardAction>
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
                      ref={nameRef}
                      label="Passkey name"
                      icon={KeyRoundIcon}
                      placeholder="For example, MacBook Pro"
                      autoComplete="off"
                      aria-keyshortcuts="P"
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
            <div className="flex flex-col gap-3 rounded-md border p-3">
              {[0, 1].map((index) => (
                <div key={index} className="flex items-center gap-3">
                  <Skeleton className="size-8 rounded-lg" />
                  <div className="flex flex-1 flex-col gap-1.5">
                    <Skeleton className="h-3 w-28" />
                    <Skeleton className="h-2.5 w-20" />
                  </div>
                </div>
              ))}
            </div>
          ) : passkeys.length === 0 ? (
            <EmptyState
              icon={<FingerprintIcon />}
              title="No passkeys registered"
              description="Add a passkey on this device for passwordless sign-in."
            />
          ) : (
            <div className="flex flex-col divide-y rounded-md border">
              {passkeys.map((pk) => {
                const synced = pk.backedUp || pk.deviceType === 'multiDevice'
                return (
                  <div
                    key={pk.id}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        aria-hidden="true"
                        className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                      >
                        <FingerprintIcon className="size-4" />
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <span className="flex items-center gap-1.5">
                          <TruncatedText className="font-medium">
                            {pk.name || 'Unnamed passkey'}
                          </TruncatedText>
                          {synced ? (
                            <Badge variant="secondary">
                              <CloudIcon data-icon="inline-start" />
                              Synced
                            </Badge>
                          ) : null}
                        </span>
                        <span className="lv-num text-xs text-muted-foreground">
                          Added {formatDate(pk.createdAt, 'Recently added')}
                        </span>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => setDeleteTarget(pk)}
                      aria-label={`Delete ${pk.name || 'passkey'}`}
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                )
              })}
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
