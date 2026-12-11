import { signUpPasswordSchema } from '@lumavault/ui/auth'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { ByteAmountInput } from '#/components/storage/byte-amount-input'
import { floorBytesToAmount, parseByteAmount } from '#/lib/storage-cap'
import {
  HouseIcon,
  InfoIcon,
  LockKeyholeIcon,
  MailIcon,
  UserRoundIcon,
} from 'lucide-react'
import { z } from 'zod'

import { SetupSection } from './setup-section'

function setupSchema(ceilingBytes: bigint | undefined) {
  return signUpPasswordSchema
    .extend({
      confirmPassword: z.string().min(1, 'Confirm your password.'),
      householdName: z
        .string()
        .trim()
        .min(1, 'Enter a name for your household.'),
      storageLimit: z
        .object({
          amount: z.string(),
          unit: z.enum(['B', 'MB', 'GB', 'TB']),
        })
        .refine(
          ({ amount, unit }) => parseByteAmount(amount, unit) !== null,
          'Enter a whole number.',
        )
        .refine(
          ({ amount, unit }) => {
            const bytes = parseByteAmount(amount, unit)
            return bytes === null || ceilingBytes === undefined
              ? true
              : bytes <= ceilingBytes
          },
          `Enter at most ${formatBytes(ceilingBytes ?? 0n)}.`,
        ),
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: 'Passwords do not match.',
    })
}

export interface SetupFormValues {
  name: string
  email: string
  password: string
  householdName: string
  storageLimitBytes: bigint
}

export interface SetupFormProps {
  adminEmailRequired?: boolean
  // The highest instance limit the disk allows today. Unset when the Gateway cannot be reached.
  storageLimitCeilingBytes?: bigint
  isSubmitting: boolean
  error: string | null
  onSubmit: (values: SetupFormValues) => Promise<void> | void
}

export function SetupForm({
  adminEmailRequired = false,
  storageLimitCeilingBytes,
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
      storageLimit:
        storageLimitCeilingBytes === undefined
          ? { amount: '', unit: 'GB' as const }
          : floorBytesToAmount(storageLimitCeilingBytes),
    },
    validators: {
      onSubmit: setupSchema(storageLimitCeilingBytes),
    },
    onSubmit: async ({ value }) => {
      await onSubmit({
        name: value.name.trim(),
        email: value.email,
        password: value.password,
        householdName: value.householdName.trim(),
        storageLimitBytes:
          parseByteAmount(value.storageLimit.amount, value.storageLimit.unit) ??
          0n,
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
          <FieldGroup className="gap-6">
            <SetupSection
              step={1}
              title="Your account"
              description="This account runs the whole server as its Super-Admin."
            >
              <form.AppField name="name">
                {(field) => (
                  <field.TextField
                    label="Your name"
                    autoComplete="name"
                    icon={UserRoundIcon}
                    autoFocus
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
                    icon={MailIcon}
                    disabled={isSubmitting}
                  />
                )}
              </form.AppField>

              <form.AppField name="password">
                {(field) => (
                  <field.PasswordField
                    label="Password"
                    autoComplete="new-password"
                    icon={LockKeyholeIcon}
                    showStrength
                    disabled={isSubmitting}
                  />
                )}
              </form.AppField>

              <form.AppField name="confirmPassword">
                {(field) => (
                  <field.ConfirmPasswordField
                    matchField="password"
                    label="Confirm password"
                    autoComplete="new-password"
                    icon={LockKeyholeIcon}
                    disabled={isSubmitting}
                  />
                )}
              </form.AppField>
            </SetupSection>

            <FieldSeparator />

            <SetupSection
              step={2}
              title="Household"
              description="The people who share your media. You can invite more later."
            >
              <form.AppField name="householdName">
                {(field) => (
                  <field.TextField
                    label="Household name"
                    placeholder="For example, Smith Family"
                    icon={HouseIcon}
                    disabled={isSubmitting}
                  />
                )}
              </form.AppField>
            </SetupSection>

            <FieldSeparator />

            <SetupSection
              step={3}
              title="Storage"
              description="Everything stored on this server shares this limit."
            >
              <form.AppField name="storageLimit">
                {(field) => {
                  const inputId = `${field.form.formId}-${field.name}`
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid
                  return (
                    <Field data-invalid={isInvalid || undefined}>
                      <FieldLabel htmlFor={inputId}>Storage limit</FieldLabel>
                      <ByteAmountInput
                        id={inputId}
                        name={field.name}
                        amount={field.state.value.amount}
                        unit={field.state.value.unit}
                        onBlur={field.handleBlur}
                        onChange={field.handleChange}
                        invalid={isInvalid}
                        disabled={isSubmitting}
                      />
                      <FieldDescription>
                        {storageLimitCeilingBytes === undefined
                          ? 'The storage Gateway cannot be reached, so free disk space is unknown.'
                          : `The disk allows up to ${formatBytes(storageLimitCeilingBytes)} today.`}
                      </FieldDescription>
                      {isInvalid ? (
                        <FieldError errors={field.state.meta.errors} />
                      ) : null}
                    </Field>
                  )
                }}
              </form.AppField>
            </SetupSection>

            <form.SubmitButton loading={isSubmitting} className="w-full">
              Complete setup
            </form.SubmitButton>
          </FieldGroup>
        </form.AppForm>
      </form>
    </>
  )
}
