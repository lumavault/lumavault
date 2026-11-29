import { signUpPasswordSchema } from '@lumavault/ui/auth'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { InfoIcon } from 'lucide-react'
import { z } from 'zod'

const setupSchema = signUpPasswordSchema
  .extend({
    confirmPassword: z.string().min(1, 'Confirm your password.'),
    householdName: z.string().trim().min(1, 'Enter a name for your household.'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match.',
  })

export interface SetupFormValues {
  name: string
  email: string
  password: string
  householdName: string
}

export interface SetupFormProps {
  adminEmailRequired?: boolean
  isSubmitting: boolean
  error: string | null
  onSubmit: (values: SetupFormValues) => Promise<void> | void
}

export function SetupForm({
  adminEmailRequired = false,
  isSubmitting,
  error,
  onSubmit,
}: SetupFormProps) {
  const form = useAppForm({
    defaultValues: {
      name: '',
      email: '',
      password: '',
      confirmPassword: '',
      householdName: '',
    },
    validators: {
      onSubmit: setupSchema,
    },
    onSubmit: async ({ value }) => {
      await onSubmit({
        name: value.name.trim(),
        email: value.email,
        password: value.password,
        householdName: value.householdName.trim(),
      })
    },
  })

  return (
    <>
      {adminEmailRequired ? (
        <StatusAlert
          icon={<InfoIcon />}
          title="Admin email required"
          description="This server is configured to accept only its preset admin email address during setup."
        />
      ) : null}

      {error ? <StatusAlert variant="destructive" description={error} /> : null}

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
                  label="Your name"
                  autoComplete="name"
                  disabled={isSubmitting}
                />
              )}
            </form.AppField>

            <form.AppField name="email">
              {(field) => (
                <field.TextField
                  label="Email"
                  type="email"
                  autoComplete="email"
                  disabled={isSubmitting}
                />
              )}
            </form.AppField>

            <form.AppField name="password">
              {(field) => (
                <field.PasswordField
                  label="Password"
                  autoComplete="new-password"
                  disabled={isSubmitting}
                />
              )}
            </form.AppField>

            <form.AppField name="confirmPassword">
              {(field) => (
                <field.PasswordField
                  label="Confirm password"
                  autoComplete="new-password"
                  disabled={isSubmitting}
                />
              )}
            </form.AppField>

            <form.AppField name="householdName">
              {(field) => (
                <field.TextField
                  label="Household name"
                  placeholder="For example, Smith Family"
                  disabled={isSubmitting}
                />
              )}
            </form.AppField>

            <form.SubmitButton loading={isSubmitting} className="w-full">
              Complete setup
            </form.SubmitButton>
          </FieldGroup>
        </form.AppForm>
      </form>
    </>
  )
}
