import type * as React from 'react'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '#components/ui/field'

interface FormFieldProps {
  id: string
  label: React.ReactNode
  description?: React.ReactNode
  error?: React.ReactNode
  errors?: React.ComponentProps<typeof FieldError>['errors']
  invalid?: boolean
  disabled?: boolean
  children: React.ReactNode
  className?: string
}

function FormField({
  id,
  label,
  description,
  error,
  errors,
  invalid,
  disabled,
  children,
  className,
}: FormFieldProps) {
  const isInvalid =
    invalid ?? (Boolean(error) || Boolean(errors && errors.length > 0))

  return (
    <Field
      data-invalid={isInvalid || undefined}
      data-disabled={disabled || undefined}
      className={className}
    >
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {children}
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {isInvalid ? <FieldError errors={errors}>{error}</FieldError> : null}
    </Field>
  )
}

export { FormField }
export type { FormFieldProps }
