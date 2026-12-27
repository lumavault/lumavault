import { cn } from '@lumavault/ui/lib/utils'
import { CastIcon } from 'lucide-react'

import { ControlButton } from './control-button'
import { openCastDialog, useCast } from './use-cast'

// Shows where Chrome can cast and the deployment has a Cast application ID. Chrome's own dialog
// lists the TVs, and offers to stop once one is connected.
export function CastButton({ className }: { className?: string }) {
  const cast = useCast()
  if (!cast.available) {
    return null
  }
  return (
    <ControlButton
      aria-label="Cast"
      aria-pressed={cast.connected}
      onClick={openCastDialog}
      className={cn(
        cast.connected && 'text-primary hover:text-primary',
        className,
      )}
    >
      <CastIcon />
    </ControlButton>
  )
}
