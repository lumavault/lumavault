import { cn } from '@lumavault/ui/lib/utils'

// Art of a title whose file was removed, dimmed so it reads as present but not playable.
export const NOT_AVAILABLE_ART_CLASS = 'opacity-40 grayscale'

// The only words a viewer sees about a title whose file was removed.
export function NotAvailableLabel({
  className,
  children = 'Not available',
}: {
  className?: string
  children?: string
}) {
  return (
    <span
      data-testid="not-available"
      className={cn('text-sm font-medium text-muted-foreground', className)}
    >
      {children}
    </span>
  )
}
