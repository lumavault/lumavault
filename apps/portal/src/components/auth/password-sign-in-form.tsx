import { signInPasswordSchema } from '@lumavault/ui/auth'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { Link } from '@tanstack/react-router'
import { LockKeyholeIcon, MailIcon } from 'lucide-react'

export interface PasswordSignInValues {
  email: string
  password: string
}

export interface PasswordSignInFormProps {
  disabled?: boolean
  autoFocusEmail?: boolean
  isSubmitting?: boolean
  submitLabel?: string
  // Where to go after signing in, carried along if the visitor resets their password first.
  returnTo?: string | null
  onSubmit: (values: PasswordSignInValues) => Promise<void> | void
}

export function PasswordSignInForm({
  disabled = false,
  autoFocusEmail = false,
  isSubmitting = false,
  submitLabel = 'Sign in',
  returnTo,
  onSubmit,
}: PasswordSignInFormProps) {
  const form = useAppForm({
    defaultValues: {
      email: '',
      password: '',
    },
    validators: {
      onSubmit: signInPasswordSchema,
    },
    onSubmit: async ({ value }) => {
      await onSubmit(value)
    },
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
      noValidate
    >
      <form.AppForm>
        <FieldGroup>
          <form.AppField name="email">
            {(field) => (
              <field.TextField
                label="Email"
                type="email"
                autoComplete="email"
                icon={MailIcon}
                autoFocus={autoFocusEmail}
                disabled={disabled || isSubmitting}
              />
            )}
          </form.AppField>

          <form.AppField name="password">
            {(field) => (
              <field.PasswordField
                label="Password"
                autoComplete="current-password"
                icon={LockKeyholeIcon}
                disabled={disabled || isSubmitting}
              />
            )}
          </form.AppField>

          <div className="flex justify-end">
            <Link
              to="/forgot-password"
              search={returnTo ? { returnTo } : undefined}
              className="text-xs text-muted-foreground underline-offset-4 hover:underline"
            >
              Forgot password?
            </Link>
          </div>

          <form.SubmitButton
            loading={isSubmitting}
            disabled={disabled}
            className="w-full"
          >
            {submitLabel}
          </form.SubmitButton>
        </FieldGroup>
      </form.AppForm>
    </form>
  )
}
