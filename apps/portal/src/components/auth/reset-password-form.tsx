import * as React from 'react'
import {
  mapAuthError,
  resetPasswordSchema,
  useAuthClient,
} from '@lumavault/ui/auth'
import { buttonVariants } from '@lumavault/ui/components/ui/button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { Link } from '@tanstack/react-router'
import { ArrowLeftIcon, Link2OffIcon, LockKeyholeIcon } from 'lucide-react'

export interface ResetPasswordFormProps {
  token?: string
  urlError?: string | null
  returnTo?: string
  onSuccess: () => Promise<void> | void
}

function mapResetError(error: unknown): string {
  const e = (error && typeof error === 'object' ? error : {}) as Record<
    string,
    unknown
  >
  const code = typeof e.code === 'string' ? e.code.toUpperCase() : undefined
  if (code === 'INVALID_TOKEN' || code === 'TOKEN_EXPIRED') {
    return 'That password reset link is invalid or has expired. Request a new one.'
  }
  return mapAuthError(error)
}

export function ResetPasswordForm({
  token,
  urlError,
  returnTo,
  onSuccess,
}: ResetPasswordFormProps) {
  const authClient = useAuthClient()
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = React.useState(false)

  const form = useAppForm({
    defaultValues: {
      newPassword: '',
      confirmPassword: '',
    },
    validators: {
      onSubmit: resetPasswordSchema,
    },
    onSubmitInvalid: () => {
      setSubmitError(null)
    },
    onSubmit: async ({ value }) => {
      if (!token) {
        return
      }
      setSubmitError(null)
      setIsSubmitting(true)
      try {
        const result = await authClient.resetPassword({
          newPassword: value.newPassword,
          token,
        })
        if (result.error) {
          setSubmitError(mapResetError(result.error))
          return
        }
        await onSuccess()
      } catch (err) {
        setSubmitError(mapResetError(err))
      } finally {
        setIsSubmitting(false)
      }
    },
  })

  if (urlError || !token) {
    return (
      <div className="flex flex-col gap-3">
        <StatusAlert
          variant="destructive"
          icon={<Link2OffIcon />}
          description={
            urlError ??
            'That password reset link is invalid or has expired. Request a new one.'
          }
        />
        <Link
          to="/forgot-password"
          search={returnTo ? { returnTo } : undefined}
          className={buttonVariants()}
        >
          Request a new reset link
        </Link>
        <Link
          to="/login"
          search={returnTo ? { returnTo } : undefined}
          className={buttonVariants({ variant: 'ghost' })}
        >
          <ArrowLeftIcon data-icon="inline-start" />
          Back to sign in
        </Link>
      </div>
    )
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      {submitError ? (
        <StatusAlert variant="destructive" description={submitError} />
      ) : null}

      <form.AppForm>
        <FieldGroup>
          <form.AppField name="newPassword">
            {(field) => (
              <field.PasswordField
                label="New password"
                autoComplete="new-password"
                icon={LockKeyholeIcon}
                showStrength
                autoFocus
                disabled={isSubmitting}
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
                disabled={isSubmitting}
              />
            )}
          </form.AppField>

          <form.SubmitButton loading={isSubmitting} className="w-full">
            Reset password
          </form.SubmitButton>
        </FieldGroup>
      </form.AppForm>
    </form>
  )
}
