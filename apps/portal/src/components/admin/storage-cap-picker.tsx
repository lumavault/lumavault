import * as React from 'react'
import { Button } from '@lumavault/ui/components/ui/button'
import { FieldLabel } from '@lumavault/ui/components/ui/field'
import { cn } from '@lumavault/ui/lib/utils'
import { ByteAmountInput } from '#/components/storage/byte-amount-input'
import { parseStorageCapDraft, type StorageCapDraft } from '#/lib/storage-cap'
import { InfinityIcon, PencilLineIcon } from 'lucide-react'

import { CHOICE_PRESSED_CLASSES, STORAGE_CAP_PRESETS } from './constants'

const PRESET_BYTES = new Map(
  STORAGE_CAP_PRESETS.map((preset) => [
    preset.id,
    parseStorageCapDraft({
      unlimited: false,
      amount: preset.amount,
      unit: preset.unit,
    }),
  ]),
)

const UNLIMITED = 'unlimited'
const CUSTOM = 'custom'

const CHOICE_CLASSES = cn('h-8 justify-center lv-num', CHOICE_PRESSED_CLASSES)

function sameDraft(a: StorageCapDraft, b: StorageCapDraft): boolean {
  return (
    a.unlimited === b.unlimited && a.amount === b.amount && a.unit === b.unit
  )
}

function matchPreset(draft: StorageCapDraft): string | null {
  if (draft.unlimited) return UNLIMITED
  const bytes = parseStorageCapDraft(draft)
  if (bytes === null) return null
  for (const [id, presetBytes] of PRESET_BYTES) {
    if (presetBytes === bytes) return id
  }
  return null
}

export interface StorageCapPickerProps {
  /** Id of the custom amount input. */
  id: string
  name: string
  labelId: string
  draft: StorageCapDraft
  onChange: (draft: StorageCapDraft) => void
  onBlur: () => void
  invalid?: boolean
  disabled?: boolean
}

/** One-click caps with Unlimited and a Custom amount, which reveals the byte input. */
export function StorageCapPicker({
  id,
  name,
  labelId,
  draft,
  onChange,
  onBlur,
  invalid,
  disabled,
}: StorageCapPickerProps) {
  // Custom mode holds the draft it last sent, so a change from outside, such as Reset, leaves it.
  const [customDraft, setCustomDraft] = React.useState<StorageCapDraft | null>(
    null,
  )
  const focusAmount = React.useRef(false)
  const matched = matchPreset(draft)
  const customMode = customDraft !== null && sameDraft(customDraft, draft)
  const active = customMode || matched === null ? CUSTOM : matched

  React.useEffect(() => {
    if (!focusAmount.current) return
    focusAmount.current = false
    document.getElementById(id)?.focus()
  })

  function choose(next: StorageCapDraft) {
    setCustomDraft(null)
    onChange(next)
    onBlur()
  }

  function editCustom(next: StorageCapDraft) {
    setCustomDraft(next)
    if (!sameDraft(next, draft)) onChange(next)
  }

  return (
    <div className="flex flex-col gap-2">
      <div
        role="group"
        aria-labelledby={labelId}
        className="grid grid-cols-3 gap-1.5"
      >
        {STORAGE_CAP_PRESETS.map((preset) => (
          <Button
            key={preset.id}
            type="button"
            variant="outline"
            aria-pressed={active === preset.id}
            disabled={disabled}
            className={CHOICE_CLASSES}
            onClick={() =>
              choose({
                unlimited: false,
                amount: preset.amount,
                unit: preset.unit,
              })
            }
          >
            {preset.label}
          </Button>
        ))}
        <Button
          type="button"
          variant="outline"
          aria-pressed={active === UNLIMITED}
          disabled={disabled}
          className={CHOICE_CLASSES}
          onClick={() => choose({ ...draft, unlimited: true })}
        >
          <InfinityIcon data-icon="inline-start" />
          Unlimited
        </Button>
        <Button
          type="button"
          variant="outline"
          aria-pressed={active === CUSTOM}
          disabled={disabled}
          className={CHOICE_CLASSES}
          onClick={() => {
            focusAmount.current = true
            editCustom({ ...draft, unlimited: false })
          }}
        >
          <PencilLineIcon data-icon="inline-start" />
          Custom
        </Button>
      </div>

      {active === CUSTOM ? (
        <>
          <FieldLabel htmlFor={id} className="sr-only">
            Custom storage cap
          </FieldLabel>
          <ByteAmountInput
            id={id}
            name={name}
            amount={draft.amount}
            unit={draft.unit}
            onBlur={onBlur}
            onChange={(next) => editCustom({ ...draft, ...next })}
            invalid={invalid}
            disabled={disabled}
          />
        </>
      ) : null}
    </div>
  )
}
