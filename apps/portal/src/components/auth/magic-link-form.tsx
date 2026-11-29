import * as React from 'react'
import { magicLinkSchema } from '@lumavault/ui/auth'
import { Button } from '@lumavault/ui/components/ui/button'
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Input } from '@lumavault/ui/components/ui/input'
import { MailIcon } from 'lucide-react'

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
  const [emailInput, setEmailInput] = React.useState('')
  const [fieldError, setFieldError] = React.useState<string | null>(null)

  const usesExternalEmail = externalEmail !== undefined
  const activeEmail = usesExternalEmail ? externalEmail : emailInput

  async function handleSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (usesExternalEmail) {
      await onSubmit(externalEmail)
      return
    }
    const parsed = magicLinkSchema.safeParse({ email: emailInput })
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? 'Enter a valid email.')
      return
    }
    setFieldError(null)
    await onSubmit(parsed.data.email)
  }

  if (sent) {
    const alert = (
      <StatusAlert
        icon={<MailIcon />}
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
    <form onSubmit={(e) => void handleSubmit(e)} noValidate>
      <FieldGroup>
        {!usesExternalEmail ? (
          <FormField id="magic-email" label="Email" error={fieldError}>
            <Input
              id="magic-email"
              type="email"
              autoComplete="email"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              aria-invalid={Boolean(fieldError) || undefined}
              disabled={disabled || isSubmitting}
            />
          </FormField>
        ) : null}

        <LoadingButton
          type="submit"
          loading={isSubmitting}
          disabled={disabled}
          icon={<MailIcon data-icon="inline-start" />}
          className="w-full"
        >
          {submitLabel}
        </LoadingButton>
      </FieldGroup>
    </form>
  )
}
