import type * as React from 'react'
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { ShortcutKeys } from '@lumavault/ui/components/ui/custom/shortcut-keys'
import { cn } from '@lumavault/ui/lib/utils'
import { ArrowUpRightIcon } from 'lucide-react'

export interface AppCardProps {
  title: string
  description: string
  icon: React.ComponentType<{ className?: string }>
  href: string
  /** Tint classes for the icon tile. */
  accentClassName?: string
  /** Key that opens this app from Home, shown as a keycap. */
  shortcut?: string
}

export function AppCard({
  title,
  description,
  icon: Icon,
  href,
  accentClassName,
  shortcut,
}: AppCardProps) {
  return (
    <Card className="group/app relative transition-[translate,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-primary/5 hover:ring-primary/30 has-[a:focus-visible]:shadow-[0_0_0_5px_var(--glow)] has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <CardHeader className="gap-3">
        <div className="flex items-start justify-between gap-2">
          <span
            aria-hidden="true"
            className={cn(
              'flex size-10 items-center justify-center rounded-xl ring-1 ring-inset transition-transform duration-200 group-hover/app:scale-105 motion-reduce:transition-none',
              accentClassName ?? 'bg-primary/10 text-primary ring-primary/20',
            )}
          >
            <Icon className="size-5" />
          </span>
          {shortcut ? (
            <ShortcutKeys
              keys={shortcut}
              className="opacity-60 transition-opacity group-hover/app:opacity-100"
            />
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <CardTitle className="text-base">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
      </CardHeader>
      <CardFooter className="mt-auto">
        {/* The link stretches over the whole card with one link name, so the card, not the link, draws the focus ring. */}
        <a
          href={href}
          rel="noreferrer"
          aria-keyshortcuts={shortcut}
          className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-muted-foreground shadow-none outline-none transition-colors group-hover/app:text-foreground after:absolute after:inset-0 after:content-['']"
        >
          Open {title}
          <ArrowUpRightIcon
            aria-hidden="true"
            className="size-3.5 transition-transform duration-200 group-hover/app:translate-x-0.5 group-hover/app:-translate-y-0.5 motion-reduce:transition-none"
          />
        </a>
      </CardFooter>
    </Card>
  )
}
