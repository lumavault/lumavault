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
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { PasswordInput } from '@lumavault/ui/components/ui/custom/inputs/password-input'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useMutation, useQuery } from '@tanstack/react-query'
import { unwrap } from '#/lib/auth-result'
import { zodFieldErrors } from '#/lib/format'
import { toast } from 'sonner'

const LINKED_ACCOUNTS_QUERY_KEY = ['auth', 'linked-accounts'] as const

type PasswordField = 'currentPassword' | 'newPassword' | 'confirmPassword'

export function PasswordCard() {
  const authClient = useAuthClient()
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

  const [currentPassword, setCurrentPassword] = React.useState('')
  const [newPassword, setNewPassword] = React.useState('')
  const [confirmPassword, setConfirmPassword] = React.useState('')
  const [pwErrors, setPwErrors] = React.useState<
    Partial<Record<PasswordField, string>>
  >({})

  const isChangingPassword = changePasswordMutation.isPending
  const hasCredentialAccount = (linkedAccountsQuery.data ?? []).some(
    (account) => account.providerId === 'credential',
  )

  function handlePasswordSubmit(event: React.FormEvent) {
    event.preventDefault()
    const parsed = changePasswordSchema.safeParse({
      currentPassword,
      newPassword,
      confirmPassword,
    })
    if (!parsed.success) {
      changePasswordMutation.reset()
      setPwErrors(zodFieldErrors<PasswordField>(parsed.error))
      return
    }
    setPwErrors({})
    changePasswordMutation.mutate(
      {
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
      },
      {
        onSuccess: () => {
          setCurrentPassword('')
          setNewPassword('')
          setConfirmPassword('')
          toast.success('Password updated. Other devices were signed out.')
        },
      },
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>
          Update the password for your account. Other devices will be signed
          out.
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
          <p className="text-sm text-muted-foreground">
            This account signs in with magic links or passkeys and does not have
            a password set.
          </p>
        ) : (
          <form
            onSubmit={handlePasswordSubmit}
            noValidate
            className="flex flex-col gap-4"
          >
            {changePasswordMutation.error ? (
              <StatusAlert
                variant="destructive"
                description={mapAuthError(changePasswordMutation.error)}
              />
            ) : null}

            <FieldGroup>
              <FormField
                id="current-password"
                label="Current password"
                error={pwErrors.currentPassword}
              >
                <PasswordInput
                  id="current-password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  aria-invalid={Boolean(pwErrors.currentPassword) || undefined}
                  disabled={isChangingPassword}
                />
              </FormField>

              <FormField
                id="new-password"
                label="New password"
                error={pwErrors.newPassword}
              >
                <PasswordInput
                  id="new-password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  aria-invalid={Boolean(pwErrors.newPassword) || undefined}
                  disabled={isChangingPassword}
                />
              </FormField>

              <FormField
                id="confirm-new-password"
                label="Confirm new password"
                error={pwErrors.confirmPassword}
              >
                <PasswordInput
                  id="confirm-new-password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  aria-invalid={Boolean(pwErrors.confirmPassword) || undefined}
                  disabled={isChangingPassword}
                />
              </FormField>

              <div>
                <LoadingButton type="submit" loading={isChangingPassword}>
                  Update password
                </LoadingButton>
              </div>
            </FieldGroup>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
