import * as React from 'react'
import {
  LoadingButton,
  type LoadingButtonProps,
} from '#components/ui/custom/loading-button'
import { isApplePlatform, matchesCombo, parseShortcut } from '#shortcuts'

import { useFormContext } from './context'

// Command+Enter on Apple platforms, Control+Enter everywhere else.
const SUBMIT_SHORTCUT = 'mod+enter'
const SUBMIT_COMBO = parseShortcut(SUBMIT_SHORTCUT)[0]
const APPLE_KEYSHORTCUTS = 'Meta+Enter'
const OTHER_KEYSHORTCUTS = 'Control+Enter'

export type SubmitButtonProps = Omit<LoadingButtonProps, 'type' | 'ref'>

export function SubmitButton({
  loading,
  disabled,
  children,
  ...props
}: SubmitButtonProps) {
  const form = useFormContext()
  const buttonRef = React.useRef<HTMLButtonElement>(null)

  React.useEffect(() => {
    const button = buttonRef.current
    const formElement = button?.form
    if (!button || !formElement || !SUBMIT_COMBO) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if (!matchesCombo(event, SUBMIT_COMBO)) return
      if (button.disabled || form.state.isSubmitting) return
      event.preventDefault()
      formElement.requestSubmit(button)
    }

    formElement.addEventListener('keydown', handleKeyDown)
    return () => formElement.removeEventListener('keydown', handleKeyDown)
  }, [form])

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(isSubmitting) => (
        <LoadingButton
          ref={buttonRef}
          type="submit"
          loading={loading || isSubmitting}
          disabled={disabled}
          aria-keyshortcuts={
            isApplePlatform() ? APPLE_KEYSHORTCUTS : OTHER_KEYSHORTCUTS
          }
          {...props}
        >
          {children}
        </LoadingButton>
      )}
    </form.Subscribe>
  )
}
