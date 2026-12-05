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
  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        name={name}
        inputMode="numeric"
        value={amount}
        onBlur={onBlur}
        onChange={(e) => onChange({ amount: e.target.value, unit })}
        aria-invalid={invalid || undefined}
        disabled={disabled}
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
