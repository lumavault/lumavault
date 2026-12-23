import * as React from 'react'
import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'

export function ControlButton({
  className,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      variant="ghost"
      className={cn(
        'size-11 text-white hover:bg-white/10 hover:text-white [&_svg:not([class*=size-])]:size-6',
        className,
      )}
      {...props}
    />
  )
}
