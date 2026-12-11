import * as React from 'react'
import { Kbd, KbdGroup } from '#components/ui/kbd'
import { cn } from '#lib/utils'
import { describeShortcut, formatShortcut } from '#shortcuts'

export interface ShortcutKeysProps {
  /** Shortcut string such as "g h" or "mod+k". */
  keys: string
  /**
   * Adds screen reader text such as "G then H". Leave it off inside buttons and
   * links, where the keycaps would otherwise become part of the control's name.
   */
  announce?: boolean
  className?: string
  kbdClassName?: string
}

/** Renders a shortcut as keycaps, with "then" between the steps of a sequence. */
export function ShortcutKeys({
  keys,
  announce = false,
  className,
  kbdClassName,
}: ShortcutKeysProps) {
  const steps = formatShortcut(keys)

  return (
    <KbdGroup className={className} data-slot="shortcut-keys">
      {announce ? (
        <span className="sr-only">{describeShortcut(keys)}</span>
      ) : null}
      {steps.map((step, stepIndex) => (
        <React.Fragment key={stepIndex}>
          {stepIndex > 0 ? (
            <span
              aria-hidden
              className="text-[0.625rem] text-muted-foreground/70"
            >
              then
            </span>
          ) : null}
          {step.map((label) => (
            <Kbd
              key={label}
              aria-hidden
              className={cn(label.length > 1 && 'px-1.5', kbdClassName)}
            >
              {label}
            </Kbd>
          ))}
        </React.Fragment>
      ))}
    </KbdGroup>
  )
}
