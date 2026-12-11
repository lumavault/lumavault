import { cn } from '@lumavault/ui/lib/utils'

import { MAX_SEAT_DOTS } from './constants'

export interface SeatMeterProps {
  used: number
  pending: number
  limit: number
  className?: string
}

// One dot per seat: filled for members, hollow teal for pending invites, muted for free seats.
// Decorative, because the seat count is always written out beside it.
export function SeatMeter({ used, pending, limit, className }: SeatMeterProps) {
  if (limit <= 0 || limit > MAX_SEAT_DOTS) return null

  return (
    <span
      aria-hidden="true"
      data-slot="seat-meter"
      className={cn('inline-flex items-center gap-1', className)}
    >
      {Array.from({ length: limit }, (_, index) => (
        <span
          key={index}
          className={cn(
            'size-2 rounded-full ring-1 ring-inset',
            index < used
              ? 'bg-ring ring-ring'
              : index < used + pending
                ? 'bg-ring/15 ring-ring/70'
                : 'bg-muted ring-border',
          )}
        />
      ))}
    </span>
  )
}
