import * as React from 'react'
import { Button } from '#components/ui/button'
import { Calendar } from '#components/ui/calendar'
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
import { Popover, PopoverContent, PopoverTrigger } from '#components/ui/popover'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select'
import { Textarea } from '#components/ui/textarea'
import { cn } from '#lib/utils'
import { CalendarIcon } from 'lucide-react'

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

export interface SelectFieldItem<T extends string | number = string> {
  value: T
  label: React.ReactNode
}

export interface SelectFieldProps<T extends string | number = string> {
  id?: string
  label: React.ReactNode
  description?: React.ReactNode
  placeholder?: string
  items: ReadonlyArray<SelectFieldItem<T>>
  disabled?: boolean
  className?: string
  fieldClassName?: string
}

export function SelectField<T extends string | number = string>({
  id,
  label,
  description,
  placeholder,
  items,
  disabled,
  className,
  fieldClassName,
}: SelectFieldProps<T>) {
  const field = useFieldContext<T>()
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
      <Select
        items={items}
        value={field.state.value}
        onValueChange={(value) => {
          if (value !== null) {
            field.handleChange(value)
          }
        }}
        disabled={disabled}
      >
        <SelectTrigger
          id={inputId}
          aria-invalid={isInvalid || undefined}
          onBlur={field.handleBlur}
          className={cn('w-full', className)}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map((item) => (
              <SelectItem key={String(item.value)} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </FormField>
  )
}

export interface DateFieldProps {
  id?: string
  label: React.ReactNode
  description?: React.ReactNode
  placeholder?: string
  disablePast?: boolean
  disabled?: boolean
  className?: string
  fieldClassName?: string
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function startOfToday(): Date {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return today
}

export function DateField({
  id,
  label,
  description,
  placeholder = 'Pick a date',
  disablePast,
  disabled,
  className,
  fieldClassName,
}: DateFieldProps) {
  const field = useFieldContext<Date | null>()
  const [open, setOpen] = React.useState(false)
  const inputId = id ?? `${field.form.formId}-${field.name}`
  const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid
  const value = field.state.value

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
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) {
            field.handleBlur()
          }
        }}
      >
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              id={inputId}
              aria-invalid={isInvalid || undefined}
              disabled={disabled}
              className={cn(
                'w-full justify-start px-2.5 font-normal',
                className,
              )}
            />
          }
        >
          <CalendarIcon data-icon="inline-start" />
          {value ? (
            dateFormat.format(value)
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={value ?? undefined}
            defaultMonth={value ?? undefined}
            disabled={disablePast ? { before: startOfToday() } : undefined}
            onSelect={(date) => {
              field.handleChange(date ?? null)
              setOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>
    </FormField>
  )
}
