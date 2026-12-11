import { ShortcutButton } from '@lumavault/ui/components/ui/custom/shortcut-button'
import { cn } from '@lumavault/ui/lib/utils'
import { RefreshCwIcon } from 'lucide-react'

export interface RefreshButtonProps {
  /** Stable action id, such as admin.households.refresh. */
  id: string
  /** Palette label, such as Refresh households. */
  label: string
  isFetching: boolean
  onRefresh: () => void
}

/** The outline Refresh button on admin pages, bound to R. */
export function RefreshButton({
  id,
  label,
  isFetching,
  onRefresh,
}: RefreshButtonProps) {
  return (
    <ShortcutButton
      shortcut={{ id, label, keys: 'r', icon: RefreshCwIcon }}
      variant="outline"
      size="sm"
      disabled={isFetching}
      onClick={onRefresh}
    >
      <RefreshCwIcon
        data-icon="inline-start"
        className={cn(isFetching && 'motion-safe:animate-spin')}
      />
      Refresh
    </ShortcutButton>
  )
}
