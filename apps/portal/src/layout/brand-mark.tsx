import { cn } from '@lumavault/ui/lib/utils'
import { HardDriveIcon } from 'lucide-react'

type BrandMarkSize = 'sm' | 'md'

const SIZE_CLASSES: Record<BrandMarkSize, { tile: string; icon: string }> = {
  sm: { tile: 'size-8 rounded-lg', icon: 'size-4' },
  md: { tile: 'size-9 rounded-xl', icon: 'size-5' },
}

export interface BrandMarkProps {
  /** sm fits the sidebar header, md the auth pages. */
  size?: BrandMarkSize
  className?: string
}

/** The LumaVault tile: one glyph everywhere, so signing in never switches logos. */
export function BrandMark({ size = 'md', className }: BrandMarkProps) {
  const classes = SIZE_CLASSES[size]
  return (
    <span
      className={cn(
        'lv-brand-mark flex shrink-0 items-center justify-center text-primary-foreground',
        classes.tile,
        className,
      )}
    >
      <HardDriveIcon aria-hidden="true" className={classes.icon} />
    </span>
  )
}

export function BrandLockup({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center justify-center gap-2.5', className)}>
      <BrandMark />
      <span className="text-lg font-semibold tracking-tight">LumaVault</span>
    </div>
  )
}
