import { cn } from '@lumavault/ui/lib/utils'
import { ListPlusIcon } from 'lucide-react'

// Marks an episode queued for the viewer after one they played or asked for, until they watch it.
export function AutoQueuedNote({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground',
        className,
      )}
    >
      <ListPlusIcon aria-hidden className="size-3.5 shrink-0" />
      Automatically queued for you
    </span>
  )
}
