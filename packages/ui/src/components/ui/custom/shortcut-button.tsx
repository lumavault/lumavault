import type * as React from 'react'
import { Button } from '#components/ui/button'
import { ShortcutKeys } from '#components/ui/custom/shortcut-keys'
import { cn } from '#lib/utils'
import { useShortcutAction } from '#shortcuts'

interface ButtonShortcut {
  /** Stable action id, such as admin.invites.create. */
  id: string
  /** Command palette label, such as New household invite. */
  label: string
  /** A single key, such as c or r. */
  keys: string
  /** Palette heading. Defaults to Actions. */
  group?: string
  icon?: React.ComponentType<{ className?: string }>
  keywords?: readonly string[]
}

type ShortcutButtonProps = Omit<
  React.ComponentProps<typeof Button>,
  'onClick'
> & {
  shortcut: ButtonShortcut
  onClick: () => void
}

const SOLID_KBD_CLASSES =
  'border-primary-foreground/25 bg-primary-foreground/15 text-primary-foreground shadow-none'

/**
 * A page action button whose key also runs it and lists it in the command
 * palette. The keycap is hidden from assistive tech, so the button keeps its
 * plain name and announces the key through aria-keyshortcuts instead.
 */
function ShortcutButton({
  shortcut,
  onClick,
  disabled,
  variant,
  children,
  ...props
}: ShortcutButtonProps) {
  useShortcutAction({
    id: shortcut.id,
    label: shortcut.label,
    group: shortcut.group ?? 'Actions',
    keys: shortcut.keys,
    icon: shortcut.icon,
    keywords: shortcut.keywords,
    enabled: !disabled,
    run: onClick,
  })

  const solid = !variant || variant === 'default'

  return (
    <Button
      type="button"
      variant={variant}
      disabled={disabled}
      aria-keyshortcuts={shortcut.keys.toUpperCase()}
      onClick={onClick}
      {...props}
    >
      {children}
      <ShortcutKeys
        keys={shortcut.keys}
        className="ml-1 hidden sm:inline-flex"
        kbdClassName={cn('h-4 min-w-4', solid && SOLID_KBD_CLASSES)}
      />
    </Button>
  )
}

export { ShortcutButton }
export type { ButtonShortcut, ShortcutButtonProps }
