import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Checkbox } from '@lumavault/ui/components/ui/checkbox'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@lumavault/ui/components/ui/field'
import { Input } from '@lumavault/ui/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import { withFieldGroup } from '@lumavault/ui/form'
import { appLabel } from '@lumavault/ui/household'
import {
  ALL_APPS,
  MAX_MEMBER_LIMIT,
  parseMemberLimit,
  parseStorageCapDraft,
  toggleEnabledApp,
  type CapUnit,
  type StorageCapDraft,
} from '#/lib/storage-cap'
import { z } from 'zod'

const UNIT_ITEMS = { B: 'B', MB: 'MB', GB: 'GB', TB: 'TB' } as const

export interface AllowanceFormValues {
  capDraft: StorageCapDraft
  enabledApps: App[]
  memberLimit: string
}

export const defaultAllowanceValues: AllowanceFormValues = {
  capDraft: { unlimited: false, amount: '500', unit: 'GB' },
  enabledApps: [...ALL_APPS],
  memberLimit: '4',
}

export const allowanceSchema = z.object({
  capDraft: z
    .object({
      unlimited: z.boolean(),
      amount: z.string(),
      unit: z.enum(['B', 'MB', 'GB', 'TB']),
    })
    .refine(
      (draft) => parseStorageCapDraft(draft) !== null,
      'Enter a whole number greater than 0.',
    ),
  enabledApps: z.array(z.enum(App)).min(1, 'Select at least one enabled app.'),
  memberLimit: z
    .string()
    .refine(
      (raw) => parseMemberLimit(raw) !== null,
      'Enter a whole number between 1 and 2,147,483,647.',
    ),
})

function fieldErrors(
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

export const AllowanceFields = withFieldGroup({
  defaultValues: defaultAllowanceValues,
  props: {
    disabled: false as boolean | undefined,
  },
  render: function Render({ group, disabled }) {
    return (
      <>
        <group.Field name="capDraft">
          {(field) => {
            const inputId = `${field.form.formId}-${field.name}`
            const isInvalid =
              field.state.meta.isTouched && !field.state.meta.isValid
            const draft = field.state.value

            return (
              <Field
                data-invalid={isInvalid || undefined}
                data-disabled={disabled || undefined}
              >
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor={inputId}>Storage cap</FieldLabel>
                  <label className="flex items-center gap-2 text-xs">
                    <Checkbox
                      checked={draft.unlimited}
                      disabled={disabled}
                      onCheckedChange={(checked) => {
                        field.handleChange({
                          ...draft,
                          unlimited: checked === true,
                        })
                        field.handleBlur()
                      }}
                    />
                    Unlimited
                  </label>
                </div>
                {!draft.unlimited ? (
                  <div className="flex items-center gap-2">
                    <Input
                      id={inputId}
                      name={field.name}
                      inputMode="numeric"
                      value={draft.amount}
                      onBlur={field.handleBlur}
                      onChange={(e) =>
                        field.handleChange({ ...draft, amount: e.target.value })
                      }
                      aria-invalid={isInvalid || undefined}
                      disabled={disabled}
                    />
                    <Select
                      items={UNIT_ITEMS}
                      value={draft.unit}
                      disabled={disabled}
                      onValueChange={(val) => {
                        if (val && val in UNIT_ITEMS) {
                          field.handleChange({
                            ...draft,
                            unit: val as CapUnit,
                          })
                        }
                      }}
                    >
                      <SelectTrigger className="w-24" aria-label="Storage unit">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {Object.entries(UNIT_ITEMS).map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <FieldDescription>
                    Uses the full server setup cap (unlimited).
                  </FieldDescription>
                )}
                {isInvalid ? (
                  <FieldError errors={fieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            )
          }}
        </group.Field>

        <group.Field name="enabledApps">
          {(field) => {
            const isInvalid =
              field.state.meta.isTouched && !field.state.meta.isValid
            return (
              <FieldSet data-invalid={isInvalid || undefined}>
                <FieldLegend variant="label">Enabled apps</FieldLegend>
                <div className="flex flex-wrap gap-4">
                  {ALL_APPS.map((app) => (
                    <label
                      key={app}
                      className="flex items-center gap-2 text-sm"
                    >
                      <Checkbox
                        checked={field.state.value.includes(app)}
                        disabled={disabled}
                        onCheckedChange={(next) => {
                          field.handleChange(
                            toggleEnabledApp(
                              field.state.value,
                              app,
                              next === true,
                            ),
                          )
                          field.handleBlur()
                        }}
                      />
                      {appLabel(app)}
                    </label>
                  ))}
                </div>
                {isInvalid ? (
                  <FieldError errors={fieldErrors(field.state.meta.errors)} />
                ) : null}
              </FieldSet>
            )
          }}
        </group.Field>

        <group.AppField name="memberLimit">
          {(field) => (
            <field.TextField
              label="Member limit"
              type="number"
              min={1}
              max={MAX_MEMBER_LIMIT}
              disabled={disabled}
            />
          )}
        </group.AppField>
      </>
    )
  },
})
