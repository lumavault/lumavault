import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import { SettingsIcon } from 'lucide-react'

import { QUALITY_TIER_LABELS } from './constants'
import { ControlButton } from './control-button'
import { effectiveCap } from './quality-prefs'

export interface QualityChoice {
  // The title's tiers this device plays, highest first.
  tiers: readonly QualityTier[]
  // The highest tier to play. Unspecified means Auto.
  cap: QualityTier
  // True while a reload is under way, which would overwrite a new choice.
  disabled: boolean
  onSelect: (cap: QualityTier) => void
}

export function QualityMenu({
  quality,
  onOpenChange,
  side = 'top',
  align = 'end',
  triggerClassName,
}: {
  quality: QualityChoice
  onOpenChange?: (open: boolean) => void
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  triggerClassName?: string
}) {
  const { tiers, cap, disabled, onSelect } = quality
  if (tiers.length < 2) {
    return null
  }
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <ControlButton aria-label="Quality" className={triggerClassName} />
        }
      >
        <SettingsIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={align} className="min-w-32">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Quality</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={String(effectiveCap(cap, tiers))}
            onValueChange={(value) => onSelect(Number(value))}
          >
            {[QualityTier.QUALITY_TIER_UNSPECIFIED, ...tiers].map((tier) => (
              <DropdownMenuRadioItem
                key={tier}
                value={String(tier)}
                closeOnClick
              >
                {QUALITY_TIER_LABELS[tier]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
