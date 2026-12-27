import * as React from 'react'
import {
  forgotPasswordSchema,
  mapAuthError,
  useAuthClient,
  useAuthConfig,
} from '@lumavault/ui/auth'
import { buttonVariants } from '@lumavault/ui/components/ui/button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { Link } from '@tanstack/react-router'
import { ArrowLeftIcon, MailCheckIcon, MailIcon } from 'lucide-react'

export interface ForgotPasswordFormProps {
  returnTo?: string
}

export function ForgotPasswordForm({ returnTo }: ForgotPasswordFormProps) {
  const authClient = useAuthClient()
  const authConfig = useAuthConfig()

  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = React.useState(false)
  const [sentEmail, setSentEmail] = React.useState<string | null>(null)

  const form = useAppForm({
    defaultValues: {
      email: '',
    },
    validators: {
      onSubmit: forgotPasswordSchema,
    },
    onSubmitInvalid: () => {
      setSubmitError(null)
    },
    onSubmit: async ({ value }) => {
      setSubmitError(null)
      setIsSubmitting(true)

      const portalBase = authConfig.portalUrl.replace(/\/+$/, '')
      const query = returnTo
        ? `?${new URLSearchParams({ returnTo }).toString()}`
        : ''
      const redirectTo = `${portalBase}/reset-password${query}`

      try {
        const result = await authClient.requestPasswordReset({
          email: value.email,
          redirectTo,
        })
        if (result.error) {
          setSubmitError(mapAuthError(result.error))
          return
        }
        setSentEmail(value.email)
      } catch (err) {
        setSubmitError(mapAuthError(err))
      } finally {
        setIsSubmitting(false)
      }
    },
  })

  if (sentEmail) {
    return (
      <div className="flex flex-col gap-3">
        <StatusAlert
          variant="success"
          icon={<MailCheckIcon />}
          title="Check your email"
          description={`If an account exists for ${sentEmail}, we sent a password reset link. Open it to set a new password.`}
        />
        <Link
          to="/login"
          search={returnTo ? { returnTo } : undefined}
          className={buttonVariants({ variant: 'outline' })}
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
          <form.AppField name="email">
            {(field) => (
              <field.TextField
                label="Email"
                type="email"
                autoComplete="email"
                icon={MailIcon}
                autoFocus
                disabled={isSubmitting}
              />
            )}
          </form.AppField>

          <form.SubmitButton
            loading={isSubmitting}
            icon={<MailIcon data-icon="inline-start" />}
            className="w-full"
          >
            Send reset link
          </form.SubmitButton>
        </FieldGroup>
      </form.AppForm>

      <div className="text-center">
        <Link
          to="/login"
          search={returnTo ? { returnTo } : undefined}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-3" />
          Back to sign in
        </Link>
      </div>
    </form>
  )
}
