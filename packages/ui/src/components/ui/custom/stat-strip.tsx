import type * as React from 'react'
import { cn } from '#lib/utils'

type StatTone = 'default' | 'warning' | 'danger'

interface StatItem {
  label: string
  value: React.ReactNode
  icon?: React.ComponentType<{ className?: string }>
  /** Colors the value, for counts that need attention when above zero. */
  tone?: StatTone
}

interface StatStripProps {
  items: readonly StatItem[]
  /** A short scope note under the strip, such as "Totals for this page". */
  note?: string
  className?: string
}

const TONE_CLASSES: Record<StatTone, string> = {
  default: 'text-foreground',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-destructive',
}

// Spelled out so Tailwind sees each class.
const COLUMN_CLASSES: Record<number, string> = {
  1: 'sm:grid-cols-1',
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-4',
}

/** A quiet row of headline numbers built from data the page already loaded. */
function StatStrip({ items, note, className }: StatStripProps) {
  // On the two-column phone grid an odd last tile spans the row, so no empty cell shows.
  const oddLast = items.length % 2 === 1
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <dl
        data-slot="stat-strip"
        className={cn(
          'grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border',
          COLUMN_CLASSES[items.length] ?? 'sm:grid-cols-4',
        )}
      >
        {items.map(({ label, value, icon: Icon, tone = 'default' }, index) => (
          <div
            key={label}
            className={cn(
              'flex flex-col gap-0.5 bg-card px-4 py-3',
              oddLast &&
                index === items.length - 1 &&
                'col-span-2 sm:col-span-1',
            )}
          >
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {Icon ? <Icon aria-hidden="true" className="size-3.5" /> : null}
              {label}
            </dt>
            <dd
              className={cn(
                'text-lg font-semibold tracking-tight tabular-nums',
                TONE_CLASSES[tone],
              )}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {note ? (
        <p className="px-1 text-[0.6875rem] text-muted-foreground">{note}</p>
      ) : null}
    </div>
  )
}

export { StatStrip }
export type { StatItem, StatStripProps, StatTone }
