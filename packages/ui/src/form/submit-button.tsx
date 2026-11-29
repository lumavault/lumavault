import {
  LoadingButton,
  type LoadingButtonProps,
} from '#components/ui/custom/loading-button'

import { useFormContext } from './context'

export type SubmitButtonProps = Omit<LoadingButtonProps, 'type'>

export function SubmitButton({
  loading,
  disabled,
  children,
  ...props
}: SubmitButtonProps) {
  const form = useFormContext()

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(isSubmitting) => (
        <LoadingButton
          type="submit"
          loading={loading || isSubmitting}
          disabled={disabled}
          {...props}
        >
          {children}
        </LoadingButton>
      )}
    </form.Subscribe>
  )
}
