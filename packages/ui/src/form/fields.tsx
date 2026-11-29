import type * as React from 'react'
import { Checkbox } from '#components/ui/checkbox'
import { FormField } from '#components/ui/custom/form-field'
import {
  PasswordInput,
  type PasswordInputProps,
} from '#components/ui/custom/inputs/password-input'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '#components/ui/field'
import { Input } from '#components/ui/input'
import { Textarea } from '#components/ui/textarea'

import { useFieldContext } from './context'

function normalizeFieldErrors(
  errors: ReadonlyArray<unknown>,
): Array<{ message?: string } | undefined> {
  return errors.map((error) => {
    if (typeof error === 'string') {
      return { message: error }
    }
    if (error && typeof error === 'object' && 'message' in error) {
      const message = (error as { message?: unknown }).message
      return typeof message === 'string' ? { message } : undefined
    }
    return undefined
  })
}

export type TextFieldProps = Omit<
  React.ComponentProps<typeof Input>,
  'name' | 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'aria-invalid'
> & {
  label: React.ReactNode
  description?: React.ReactNode
  fieldClassName?: string
  action?: React.ReactNode
}

export function TextField({
  id,
  label,
  description,
  disabled,
  fieldClassName,
  action,
  ...props
}: TextFieldProps) {
  const field = useFieldContext<string>()
  const inputId = id ?? `${field.form.formId}-${field.name}`
  const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid

  const input = (
    <Input
      id={inputId}
      name={field.name}
      value={field.state.value}
      onBlur={field.handleBlur}
      onChange={(e) => field.handleChange(e.target.value)}
      aria-invalid={isInvalid || undefined}
      disabled={disabled}
      {...props}
    />
  )

  return (
    <FormField
      id={inputId}
      label={label}
      description={description}
      invalid={isInvalid}
      errors={normalizeFieldErrors(field.state.meta.errors)}
      disabled={disabled}
      className={fieldClassName}
    >
      {action ? (
        <div className="flex flex-wrap items-center gap-2 text-foreground">
          <div className="min-w-48 flex-1">{input}</div>
          {action}
        </div>
      ) : (
        input
      )}
    </FormField>
  )
}

export type PasswordFieldProps = Omit<
  PasswordInputProps,
  'name' | 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'aria-invalid'
> & {
  label: React.ReactNode
  description?: React.ReactNode
  fieldClassName?: string
}

export function PasswordField({
  id,
  label,
  description,
  disabled,
  fieldClassName,
  ...props
}: PasswordFieldProps) {
  const field = useFieldContext<string>()
  const inputId = id ?? `${field.form.formId}-${field.name}`
  const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid

  return (
    <FormField
      id={inputId}
      label={label}
      description={description}
      invalid={isInvalid}
      errors={normalizeFieldErrors(field.state.meta.errors)}
      disabled={disabled}
      className={fieldClassName}
    >
      <PasswordInput
        id={inputId}
        name={field.name}
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(e) => field.handleChange(e.target.value)}
        aria-invalid={isInvalid || undefined}
        disabled={disabled}
        {...props}
      />
    </FormField>
  )
}

export type TextareaFieldProps = Omit<
  React.ComponentProps<typeof Textarea>,
  'name' | 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'aria-invalid'
> & {
  label: React.ReactNode
  description?: React.ReactNode
  fieldClassName?: string
}

export function TextareaField({
  id,
  label,
  description,
  disabled,
  fieldClassName,
  ...props
}: TextareaFieldProps) {
  const field = useFieldContext<string>()
  const inputId = id ?? `${field.form.formId}-${field.name}`
  const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid

  return (
    <FormField
      id={inputId}
      label={label}
      description={description}
      invalid={isInvalid}
      errors={normalizeFieldErrors(field.state.meta.errors)}
      disabled={disabled}
      className={fieldClassName}
    >
      <Textarea
        id={inputId}
        name={field.name}
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(e) => field.handleChange(e.target.value)}
        aria-invalid={isInvalid || undefined}
        disabled={disabled}
        {...props}
      />
    </FormField>
  )
}

export type CheckboxFieldProps = Omit<
  React.ComponentProps<typeof Checkbox>,
  | 'name'
  | 'checked'
  | 'defaultChecked'
  | 'onCheckedChange'
  | 'onBlur'
  | 'aria-invalid'
> & {
  label: React.ReactNode
  description?: React.ReactNode
  fieldClassName?: string
}

export function CheckboxField({
  id,
  label,
  description,
  disabled,
  fieldClassName,
  ...props
}: CheckboxFieldProps) {
  const field = useFieldContext<boolean>()
  const inputId = id ?? `${field.form.formId}-${field.name}`
  const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid

  return (
    <Field
      orientation="horizontal"
      data-invalid={isInvalid || undefined}
      data-disabled={disabled || undefined}
      className={fieldClassName}
    >
      <Checkbox
        id={inputId}
        name={field.name}
        checked={field.state.value}
        onBlur={field.handleBlur}
        onCheckedChange={(checked) => field.handleChange(checked)}
        aria-invalid={isInvalid || undefined}
        disabled={disabled}
        {...props}
      />
      <FieldContent>
        <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
        {description ? (
          <FieldDescription>{description}</FieldDescription>
        ) : null}
        {isInvalid ? (
          <FieldError errors={normalizeFieldErrors(field.state.meta.errors)} />
        ) : null}
      </FieldContent>
    </Field>
  )
}
