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
  // The tier on screen. Unspecified while it is not known.
  playing: QualityTier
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
  const { tiers, cap, playing, disabled, onSelect } = quality
  if (tiers.length < 2) {
    return null
  }
  const auto = QualityTier.QUALITY_TIER_UNSPECIFIED
  const showPlaying = cap === auto && playing !== auto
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
            {[auto, ...tiers].map((tier) => (
              <DropdownMenuRadioItem
                key={tier}
                value={String(tier)}
                closeOnClick
              >
                {tier === auto && showPlaying
                  ? `${QUALITY_TIER_LABELS[auto]} (${QUALITY_TIER_LABELS[playing]})`
                  : QUALITY_TIER_LABELS[tier]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
