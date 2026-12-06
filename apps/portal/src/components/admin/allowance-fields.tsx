import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { Checkbox } from '@lumavault/ui/components/ui/checkbox'
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from '@lumavault/ui/components/ui/field'
import { normalizeFieldErrors, withFieldGroup } from '@lumavault/ui/form'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { APP_CATALOG } from '#/lib/apps'
import {
  ALL_APPS,
  MAX_MEMBER_LIMIT,
  parseMemberLimit,
  parseStorageCapDraft,
  toggleEnabledApp,
  type StorageCapDraft,
} from '#/lib/storage-cap'
import { MinusIcon, PlusIcon, UsersIcon } from 'lucide-react'
import { z } from 'zod'

import { StorageCapPicker } from './storage-cap-picker'

export interface AllowanceFormValues {
  capDraft: StorageCapDraft
  enabledApps: App[]
  memberLimit: string
}

/** What a household already uses, so lowering its allowance can warn in place. */
export interface AllowanceUsage {
  usedBytes: bigint
  memberCount: number
  pendingInviteCount: number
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

const WARNING_CLASSES = 'text-amber-600 dark:text-amber-400'

function capWarning(
  draft: StorageCapDraft,
  usage: AllowanceUsage | undefined,
): string | null {
  if (!usage || draft.unlimited) return null
  const capBytes = parseStorageCapDraft(draft)
  if (capBytes === null || capBytes >= usage.usedBytes) return null
  return `Below the ${formatBytes(usage.usedBytes)} already stored. New uploads will be blocked until usage drops.`
}

function memberWarning(
  raw: string,
  usage: AllowanceUsage | undefined,
): string | null {
  if (!usage) return null
  const limit = parseMemberLimit(raw)
  const seats = usage.memberCount + usage.pendingInviteCount
  if (limit === null || limit >= seats) return null
  return `Below the ${seats} members and pending invites already counted. New invites will be blocked.`
}

export const AllowanceFields = withFieldGroup({
  defaultValues: defaultAllowanceValues,
  props: {
    disabled: false as boolean | undefined,
    usage: undefined as AllowanceUsage | undefined,
  },
  render: function Render({ group, disabled, usage }) {
    return (
      <>
        <group.Field name="capDraft">
          {(field) => {
            const inputId = `${field.form.formId}-${field.name}`
            const legendId = `${inputId}-legend`
            const isInvalid =
              field.state.meta.isTouched && !field.state.meta.isValid
            const draft = field.state.value
            const warning = capWarning(draft, usage)

            return (
              <FieldSet
                data-invalid={isInvalid || undefined}
                data-disabled={disabled || undefined}
              >
                <FieldLegend id={legendId} variant="label">
                  Storage cap
                </FieldLegend>
                <StorageCapPicker
                  id={inputId}
                  name={field.name}
                  labelId={legendId}
                  draft={draft}
                  onChange={field.handleChange}
                  onBlur={field.handleBlur}
                  invalid={isInvalid}
                  disabled={disabled}
                />
                {draft.unlimited ? (
                  <FieldDescription>
                    Uses the full server setup cap (unlimited).
                  </FieldDescription>
                ) : null}
                {warning ? (
                  <FieldDescription className={WARNING_CLASSES}>
                    {warning}
                  </FieldDescription>
                ) : null}
                {isInvalid ? (
                  <FieldError
                    errors={normalizeFieldErrors(field.state.meta.errors)}
                  />
                ) : null}
              </FieldSet>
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
                <div className="grid grid-cols-3 gap-1.5">
                  {APP_CATALOG.map(({ app, title, icon: Icon }) => (
                    <label
                      key={app}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border p-2 text-sm transition-colors hover:bg-muted/50 has-data-checked:border-ring/60 has-data-checked:bg-ring/5 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-60"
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
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{title}</span>
                    </label>
                  ))}
                </div>
                {isInvalid ? (
                  <FieldError
                    errors={normalizeFieldErrors(field.state.meta.errors)}
                  />
                ) : null}
              </FieldSet>
            )
          }}
        </group.Field>

        <group.AppField name="memberLimit">
          {(field) => {
            const current = parseMemberLimit(field.state.value)
            const warning = memberWarning(field.state.value, usage)
            const step = (delta: 1 | -1) => {
              const next = Math.min(
                Math.max((current ?? 1) + delta, 1),
                MAX_MEMBER_LIMIT,
              )
              field.handleChange(String(next))
              field.handleBlur()
            }

            return (
              <field.TextField
                label="Member limit"
                type="number"
                min={1}
                max={MAX_MEMBER_LIMIT}
                icon={UsersIcon}
                className="lv-num"
                disabled={disabled}
                description={
                  warning ? (
                    <span className={WARNING_CLASSES}>{warning}</span>
                  ) : undefined
                }
                action={
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label="Decrease member limit"
                      disabled={disabled || current === null || current <= 1}
                      onClick={() => step(-1)}
                    >
                      <MinusIcon />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label="Increase member limit"
                      disabled={
                        disabled ||
                        (current !== null && current >= MAX_MEMBER_LIMIT)
                      }
                      onClick={() => step(1)}
                    >
                      <PlusIcon />
                    </Button>
                  </div>
                }
              />
            )
          }}
        </group.AppField>
      </>
    )
  },
})
