import * as React from 'react'
import {
  changePasswordSchema,
  mapAuthError,
  useAuthClient,
} from '@lumavault/ui/auth'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useAppForm } from '@lumavault/ui/form'
import { useShortcutAction } from '@lumavault/ui/shortcuts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { unwrap } from '#/lib/auth-result'
import {
  KeySquareIcon,
  LockKeyholeIcon,
  LockKeyholeOpenIcon,
} from 'lucide-react'
import { toast } from 'sonner'

import { CreatePasswordForm } from './create-password-form'

const LINKED_ACCOUNTS_QUERY_KEY = ['auth', 'linked-accounts'] as const

export function PasswordCard() {
  const authClient = useAuthClient()
  const queryClient = useQueryClient()
  const linkedAccountsQuery = useQuery({
    queryKey: LINKED_ACCOUNTS_QUERY_KEY,
    retry: false,
    queryFn: async () => unwrap(await authClient.listAccounts()) ?? [],
  })

  const changePasswordMutation = useMutation({
    mutationFn: async (input: {
      currentPassword: string
      newPassword: string
    }) =>
      unwrap(
        await authClient.changePassword({
          ...input,
          revokeOtherSessions: true,
        }),
      ),
  })

  const form = useAppForm({
    defaultValues: {
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    },
    validators: {
      onSubmit: changePasswordSchema,
    },
    onSubmitInvalid: () => {
      changePasswordMutation.reset()
    },
    onSubmit: async ({ value }) => {
      try {
        await changePasswordMutation.mutateAsync({
          currentPassword: value.currentPassword,
          newPassword: value.newPassword,
        })
        form.reset()
        toast.success('Password updated. Other devices were signed out.')
      } catch {
        // Error state is rendered from changePasswordMutation.error.
      }
    },
  })

  const isChangingPassword = changePasswordMutation.isPending
  const hasCredentialAccount = (linkedAccountsQuery.data ?? []).some(
    (account) => account.providerId === 'credential',
  )
  const cardRef = React.useRef<HTMLDivElement>(null)

  // Palette only: focuses whichever password form is showing, change or create.
  useShortcutAction(
    linkedAccountsQuery.isSuccess && {
      id: 'account.password',
      label: hasCredentialAccount ? 'Change password' : 'Create password',
      group: 'Actions',
      icon: KeySquareIcon,
      keywords: ['password', 'security', 'sign in'],
      run: () =>
        cardRef.current?.querySelector<HTMLInputElement>('input')?.focus(),
    },
  )

  return (
    <Card ref={cardRef}>
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>
          {hasCredentialAccount || linkedAccountsQuery.isPending
            ? 'Update the password for your account. Other devices will be signed out.'
            : 'Set a password so you can also sign in with your email and password.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {linkedAccountsQuery.isPending ? (
          <div className="flex flex-col gap-5">
            {[0, 1, 2].map((index) => (
              <div key={index} className="flex flex-col gap-2">
                <Skeleton className="h-3 w-28" />
                <Skeleton className="h-8 w-full" />
              </div>
            ))}
            <Skeleton className="h-7 w-32" />
          </div>
        ) : linkedAccountsQuery.error ? (
          <StatusAlert
            variant="destructive"
            description={mapAuthError(linkedAccountsQuery.error)}
          />
        ) : !hasCredentialAccount ? (
          <CreatePasswordForm
            onSuccess={async () => {
              await queryClient.invalidateQueries({
                queryKey: LINKED_ACCOUNTS_QUERY_KEY,
              })
              toast.success(
                'Password created. You can now sign in with your email and password.',
              )
            }}
          />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void form.handleSubmit()
            }}
            noValidate
            className="flex flex-col gap-4"
          >
            {changePasswordMutation.error ? (
              <StatusAlert
                variant="destructive"
                description={mapAuthError(changePasswordMutation.error)}
              />
            ) : null}

            <form.AppForm>
              <FieldGroup>
                <form.AppField name="currentPassword">
                  {(field) => (
                    <field.PasswordField
                      label="Current password"
                      autoComplete="current-password"
                      icon={LockKeyholeOpenIcon}
                      disabled={isChangingPassword}
                    />
                  )}
                </form.AppField>

                <form.AppField name="newPassword">
                  {(field) => (
                    <field.PasswordField
                      label="New password"
                      autoComplete="new-password"
                      icon={LockKeyholeIcon}
                      showStrength
                      disabled={isChangingPassword}
                    />
                  )}
                </form.AppField>

                <form.AppField name="confirmPassword">
                  {(field) => (
                    <field.ConfirmPasswordField
                      matchField="newPassword"
                      label="Confirm new password"
                      autoComplete="new-password"
                      icon={LockKeyholeIcon}
                      disabled={isChangingPassword}
                    />
                  )}
                </form.AppField>

                <div>
                  <form.SubmitButton loading={isChangingPassword}>
                    Update password
                  </form.SubmitButton>
                </div>
              </FieldGroup>
            </form.AppForm>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
