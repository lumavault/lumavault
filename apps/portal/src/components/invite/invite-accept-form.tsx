import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { HouseIcon } from 'lucide-react'
import { z } from 'zod'

const newHouseholdSchema = z.object({
  householdName: z.string().trim().min(1, 'Enter a name for your household.'),
})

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
  const form = useAppForm({
    defaultValues: {
      householdName: '',
    },
    validators: isNewHousehold ? { onSubmit: newHouseholdSchema } : undefined,
    onSubmit: async ({ value }) => {
      await onSubmit(isNewHousehold ? value.householdName.trim() : '')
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
          {error ? (
            <StatusAlert variant="destructive" description={error} />
          ) : null}

          {isNewHousehold ? (
            <form.AppField name="householdName">
              {(field) => (
                <field.TextField
                  label="Household name"
                  placeholder="For example, Patel Home"
                  icon={HouseIcon}
                  autoFocus
                  disabled={isSubmitting}
                />
              )}
            </form.AppField>
          ) : null}

          <form.SubmitButton loading={isSubmitting} className="w-full">
            {submitLabel}
          </form.SubmitButton>
        </FieldGroup>
      </form.AppForm>
    </form>
  )
}
