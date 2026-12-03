import type * as React from 'react'
import { cn } from '#lib/utils'

const SEGMENT_COLORS = ['bg-primary', 'bg-chart-2', 'bg-chart-1'] as const

export interface StackedBarSegment {
  label: string
  value: bigint
}

interface StackedBarProps {
  segments: readonly StackedBarSegment[]
  max: bigint
  formatValue: (value: bigint) => React.ReactNode
  'aria-label': string
  className?: string
}

// Tenths of a percent, in bigint math so byte counts above 2^53 keep precision.
function percentOf(value: bigint, scale: bigint): number {
  if (scale <= 0n) return 0
  return Number((value * 1000n) / scale) / 10
}

function StackedBar({
  segments,
  max,
  formatValue,
  'aria-label': ariaLabel,
  className,
}: StackedBarProps) {
  // Segments past max are clipped, so an over-full bar still ends at 100%. A zero max is
  // already full, so the bar then splits by each segment's share of the total.
  const total = segments.reduce((sum, segment) => sum + segment.value, 0n)
  const scale = max > 0n ? max : total
  let remaining = scale
  const widths = segments.map((segment) => {
    const shown = segment.value < remaining ? segment.value : remaining
    remaining -= shown
    return percentOf(shown, scale)
  })

  return (
    <div
      data-slot="stacked-bar"
      className={cn('flex flex-col gap-3', className)}
    >
      <div
        role="img"
        aria-label={ariaLabel}
        className="flex h-2 w-full overflow-hidden rounded-md bg-muted"
      >
        {segments.map((segment, index) => (
          <div
            key={segment.label}
            data-slot="stacked-bar-segment"
            className={cn(
              'h-full transition-all',
              SEGMENT_COLORS[index % SEGMENT_COLORS.length],
            )}
            style={{ width: `${widths[index]}%` }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        {segments.map((segment, index) => (
          <li key={segment.label} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                'size-2 rounded-full',
                SEGMENT_COLORS[index % SEGMENT_COLORS.length],
              )}
            />
            <span>{segment.label}</span>
            <span className="font-medium text-foreground tabular-nums">
              {formatValue(segment.value)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export { StackedBar }
