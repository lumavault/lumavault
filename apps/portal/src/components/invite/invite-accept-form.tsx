import * as React from 'react'
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Input } from '@lumavault/ui/components/ui/input'

export interface InviteAcceptFormProps {
  isNewHousehold: boolean
  submitLabel: string
  isSubmitting: boolean
  error: string | null
  onSubmit: (householdName: string) => Promise<void> | void
}

export function InviteAcceptForm({
  isNewHousehold,
  submitLabel,
  isSubmitting,
  error,
  onSubmit,
}: InviteAcceptFormProps) {
  const [householdName, setHouseholdName] = React.useState('')
  const [householdError, setHouseholdError] = React.useState<string | null>(
    null,
  )

  async function handleSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isNewHousehold && !householdName.trim()) {
      setHouseholdError('Enter a name for your household.')
      return
    }
    setHouseholdError(null)
    await onSubmit(isNewHousehold ? householdName.trim() : '')
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} noValidate>
      <FieldGroup>
        {error ? (
          <StatusAlert variant="destructive" description={error} />
        ) : null}

        {isNewHousehold ? (
          <FormField
            id="join-household-name"
            label="Household name"
            error={householdError}
          >
            <Input
              id="join-household-name"
              placeholder="For example, Patel Home"
              value={householdName}
              onChange={(e) => setHouseholdName(e.target.value)}
              aria-invalid={Boolean(householdError) || undefined}
              disabled={isSubmitting}
            />
          </FormField>
        ) : null}

        <LoadingButton type="submit" loading={isSubmitting} className="w-full">
          {submitLabel}
        </LoadingButton>
      </FieldGroup>
    </form>
  )
}
