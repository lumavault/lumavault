import { cn } from '@lumavault/ui/lib/utils'
import { ListPlusIcon } from 'lucide-react'

// Marks an episode queued for the viewer after one they played or asked for, until they watch it.
// compact shortens it on phones, for rows with little room beside their actions.
export function AutoQueuedNote({
  compact = false,
  className,
}: {
  compact?: boolean
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground',
        className,
      )}
    >
      <ListPlusIcon aria-hidden className="size-3.5 shrink-0" />
      {compact ? <span className="sm:hidden">Auto-queued</span> : null}
      <span className={compact ? 'max-sm:hidden' : undefined}>
        Automatically queued for you
      </span>
    </span>
  )
}
