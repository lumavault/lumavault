import { signInPasswordSchema } from '@lumavault/ui/auth'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'

export interface PasswordSignInValues {
  email: string
  password: string
}

export interface PasswordSignInFormProps {
  disabled?: boolean
  isSubmitting?: boolean
  submitLabel?: string
  onSubmit: (values: PasswordSignInValues) => Promise<void> | void
}

export function PasswordSignInForm({
  disabled = false,
  isSubmitting = false,
  submitLabel = 'Sign in',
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
                disabled={disabled || isSubmitting}
              />
            )}
          </form.AppField>

          <form.AppField name="password">
            {(field) => (
              <field.PasswordField
                label="Password"
                autoComplete="current-password"
                disabled={disabled || isSubmitting}
              />
            )}
          </form.AppField>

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
