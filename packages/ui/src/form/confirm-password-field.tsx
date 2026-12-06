import { CheckIcon } from 'lucide-react'

import { useFieldContext, useFormContext } from './context'
import { PasswordField, type PasswordFieldProps } from './fields'

export type ConfirmPasswordFieldProps = Omit<
  PasswordFieldProps,
  'description' | 'showStrength'
> & {
  /** Name of the password field this one has to repeat. */
  matchField: string
}

/** A confirm password field that says so once it repeats the password. */
export function ConfirmPasswordField({
  matchField,
  ...props
}: ConfirmPasswordFieldProps) {
  const form = useFormContext()
  const field = useFieldContext<string>()

  return (
    <form.Subscribe
      selector={(state) =>
        (state.values as Record<string, unknown>)[matchField]
      }
    >
      {(password) => {
        // Hide the hint while the field shows an error so the two never disagree.
        const matches =
          field.state.meta.isValid &&
          field.state.value !== '' &&
          field.state.value === password
        return (
          <PasswordField
            {...props}
            description={
              matches ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                  <CheckIcon aria-hidden="true" className="size-3 shrink-0" />
                  Passwords match
                </span>
              ) : undefined
            }
          />
        )
      }}
    </form.Subscribe>
  )
}
