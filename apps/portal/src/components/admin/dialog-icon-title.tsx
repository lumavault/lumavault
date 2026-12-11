import type * as React from 'react'
import { cn } from '@lumavault/ui/lib/utils'

export type DialogIconTone = 'brand' | 'success'

const TONE_CLASSES: Record<DialogIconTone, string> = {
  brand: 'bg-primary/10 text-primary ring-primary/20',
  success:
    'bg-emerald-500/10 text-emerald-600 ring-emerald-500/25 dark:text-emerald-400',
}

export interface DialogIconTitleProps {
  icon: React.ComponentType<{ className?: string }>
  tone?: DialogIconTone
  /** The DialogTitle, plus anything that sits beside it. */
  children: React.ReactNode
}

/** A dialog title with a tinted icon tile, matching the page header tiles. */
export function DialogIconTitle({
  icon: Icon,
  tone = 'brand',
  children,
}: DialogIconTitleProps) {
  return (
    <div className="mb-1 flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset',
          TONE_CLASSES[tone],
        )}
      >
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
