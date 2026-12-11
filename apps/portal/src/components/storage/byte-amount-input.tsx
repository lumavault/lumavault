import type * as React from 'react'
import { Input } from '@lumavault/ui/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import type { CapUnit } from '#/lib/storage-cap'

const UNIT_ITEMS = { B: 'B', MB: 'MB', GB: 'GB', TB: 'TB' } as const

// Arrow keys step the amount by one, or by this much with Shift held.
const SHIFT_STEP = 10
const WHOLE_NUMBER = /^\d*$/

export interface ByteAmountInputProps {
  id: string
  name: string
  amount: string
  unit: CapUnit
  onChange: (value: { amount: string; unit: CapUnit }) => void
  onBlur?: () => void
  invalid?: boolean
  disabled?: boolean
}

// A whole-number amount beside a byte unit picker.
export function ByteAmountInput({
  id,
  name,
  amount,
  unit,
  onChange,
  onBlur,
  invalid,
  disabled,
}: ByteAmountInputProps) {
  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    // Leave text the user is still fixing alone; stepping only makes sense on a whole number.
    if (!WHOLE_NUMBER.test(amount.trim())) return
    event.preventDefault()
    const step =
      (event.shiftKey ? SHIFT_STEP : 1) * (event.key === 'ArrowUp' ? 1 : -1)
    const next = Math.max(0, (Number(amount.trim()) || 0) + step)
    onChange({ amount: String(next), unit })
  }

  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        name={name}
        inputMode="numeric"
        value={amount}
        onBlur={onBlur}
        onChange={(e) => onChange({ amount: e.target.value, unit })}
        onKeyDown={handleKeyDown}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        className="lv-num"
      />
      <Select
        items={UNIT_ITEMS}
        value={unit}
        disabled={disabled}
        onValueChange={(val) => {
          if (val && val in UNIT_ITEMS) {
            onChange({ amount, unit: val as CapUnit })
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
  )
}
