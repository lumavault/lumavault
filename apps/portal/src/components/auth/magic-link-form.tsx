import { magicLinkSchema } from '@lumavault/ui/auth'
import { Button } from '@lumavault/ui/components/ui/button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { MailCheckIcon, MailIcon } from 'lucide-react'

export interface MagicLinkFormProps {
  externalEmail?: string
  disabled?: boolean
  isSubmitting?: boolean
  sent: boolean
  submitLabel?: string
  sentDescription?: string
  onSubmit: (email: string) => Promise<void> | void
  onReset?: () => void
}

export function MagicLinkForm({
  externalEmail,
  disabled = false,
  isSubmitting = false,
  sent,
  submitLabel = 'Send sign-in link',
  sentDescription,
  onSubmit,
  onReset,
}: MagicLinkFormProps) {
  const usesExternalEmail = externalEmail !== undefined

  const form = useAppForm({
    defaultValues: {
      email: '',
    },
    validators: usesExternalEmail ? undefined : { onSubmit: magicLinkSchema },
    onSubmit: async ({ value }) => {
      await onSubmit(usesExternalEmail ? externalEmail : value.email)
    },
  })

  if (sent) {
    const activeEmail = usesExternalEmail
      ? externalEmail
      : form.state.values.email
    const alert = (
      <StatusAlert
        variant="success"
        icon={<MailCheckIcon />}
        title="Check your email"
        description={
          sentDescription ??
          `We sent a one-time sign-in link to ${activeEmail}. Open it on this device to sign in.`
        }
      />
    )

    if (!onReset) {
      return alert
    }

    return (
      <div className="flex flex-col gap-3">
        {alert}
        <Button type="button" variant="outline" onClick={onReset}>
          Use a different email
        </Button>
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
    >
      <form.AppForm>
        <FieldGroup>
          {!usesExternalEmail ? (
            <form.AppField name="email">
              {(field) => (
                <field.TextField
                  label="Email"
                  type="email"
                  autoComplete="email"
                  icon={MailIcon}
                  disabled={disabled || isSubmitting}
                />
              )}
            </form.AppField>
          ) : null}

          <form.SubmitButton
            loading={isSubmitting}
            disabled={disabled}
            icon={<MailIcon data-icon="inline-start" />}
            className="w-full"
          >
            {submitLabel}
          </form.SubmitButton>
        </FieldGroup>
      </form.AppForm>
    </form>
  )
}
