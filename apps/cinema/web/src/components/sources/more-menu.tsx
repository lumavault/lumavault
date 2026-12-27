import type * as React from 'react'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import { EllipsisIcon } from 'lucide-react'

// The menu of less used actions on a title. Its children are the menu's items.
export function MoreMenu({
  label,
  children,
}: {
  // What the actions act on for screen readers, such as "episode 3".
  label?: string
  children: React.ReactNode
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={label ? `More for ${label}` : 'More'}
          />
        }
      >
        <EllipsisIcon className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
