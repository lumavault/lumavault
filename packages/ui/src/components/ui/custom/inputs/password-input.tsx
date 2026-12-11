import * as React from 'react'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '#components/ui/input-group'
import { ArrowBigUpDashIcon, EyeIcon, EyeOffIcon } from 'lucide-react'

type PasswordInputProps = Omit<
  React.ComponentProps<typeof InputGroupInput>,
  'type'
> & {
  /** Leading icon component, such as a lucide icon. */
  icon?: React.ComponentType<{ className?: string }>
}

function PasswordInput({
  className,
  disabled,
  icon: Icon,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = React.useState(false)
  const [capsLock, setCapsLock] = React.useState(false)

  const syncCapsLock = (event: React.KeyboardEvent<HTMLInputElement>) => {
    setCapsLock(event.getModifierState('CapsLock'))
  }

  return (
    <>
      <InputGroup data-disabled={disabled || undefined} className={className}>
        {Icon ? (
          <InputGroupAddon aria-hidden="true">
            <Icon />
          </InputGroupAddon>
        ) : null}
        <InputGroupInput
          type={visible ? 'text' : 'password'}
          disabled={disabled}
          onKeyDown={(event) => {
            syncCapsLock(event)
            onKeyDown?.(event)
          }}
          onKeyUp={(event) => {
            syncCapsLock(event)
            onKeyUp?.(event)
          }}
          onBlur={(event) => {
            setCapsLock(false)
            onBlur?.(event)
          }}
          {...props}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            disabled={disabled}
            onClick={() => setVisible((prev) => !prev)}
            aria-label={visible ? 'Hide password' : 'Show password'}
          >
            {visible ? <EyeOffIcon /> : <EyeIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {/* Always mounted, since screen readers skip a status region inserted with its text. */}
      <p
        role="status"
        data-slot="caps-lock-hint"
        className={
          capsLock
            ? 'flex items-center gap-1 text-xs/relaxed text-amber-700 dark:text-amber-400'
            : 'sr-only'
        }
      >
        {capsLock ? (
          <>
            <ArrowBigUpDashIcon
              aria-hidden="true"
              className="size-3.5 shrink-0"
            />
            Caps Lock is on
          </>
        ) : null}
      </p>
    </>
  )
}

export { PasswordInput }
export type { PasswordInputProps }
