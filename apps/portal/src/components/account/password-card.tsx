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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { unwrap } from '#/lib/auth-result'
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

  return (
    <Card>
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
          <Skeleton className="h-24 w-full" />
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
                      disabled={isChangingPassword}
                    />
                  )}
                </form.AppField>

                <form.AppField name="newPassword">
                  {(field) => (
                    <field.PasswordField
                      label="New password"
                      autoComplete="new-password"
                      disabled={isChangingPassword}
                    />
                  )}
                </form.AppField>

                <form.AppField name="confirmPassword">
                  {(field) => (
                    <field.PasswordField
                      label="Confirm new password"
                      autoComplete="new-password"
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
