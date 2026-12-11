import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import {
  API_KEY_EXPIRY_PRESETS,
  CHOICE_PRESSED_CLASSES,
  type ExpiryPreset,
} from '#/components/admin/constants'

/** Midnight today plus the preset's days or months, matching what the date picker returns. */
export function presetDate(
  preset: Pick<ExpiryPreset, 'days' | 'months'>,
  from = new Date(),
): Date {
  const date = new Date(from)
  date.setHours(0, 0, 0, 0)
  if (preset.months) date.setMonth(date.getMonth() + preset.months)
  if (preset.days) date.setDate(date.getDate() + preset.days)
  return date
}

export interface ExpiryPresetsProps {
  value: Date | null
  onChange: (date: Date) => void
  disabled?: boolean
}

/** One-click expiry dates; the highlighted chip is whichever preset the picked date matches. */
export function ExpiryPresets({
  value,
  onChange,
  disabled,
}: ExpiryPresetsProps) {
  const picked = value?.toDateString()

  return (
    <div
      role="group"
      aria-label="Expiry presets"
      className="flex flex-wrap gap-1.5"
    >
      {API_KEY_EXPIRY_PRESETS.map((preset) => {
        const date = presetDate(preset)
        return (
          <Button
            key={preset.id}
            type="button"
            variant="outline"
            size="sm"
            aria-pressed={picked === date.toDateString()}
            disabled={disabled}
            className={cn('rounded-full px-2.5', CHOICE_PRESSED_CLASSES)}
            onClick={() => onChange(date)}
          >
            {preset.label}
          </Button>
        )
      })}
    </div>
  )
}
