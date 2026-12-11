import type * as React from 'react'
import { Alert, AlertDescription, AlertTitle } from '#components/ui/alert'
import {
  AlertCircleIcon,
  CircleCheckIcon,
  TriangleAlertIcon,
} from 'lucide-react'

type StatusAlertVariant = NonNullable<
  React.ComponentProps<typeof Alert>['variant']
>

interface StatusAlertProps {
  variant?: StatusAlertVariant
  icon?: React.ReactNode
  title?: React.ReactNode
  description: React.ReactNode
  className?: string
}

function defaultIcon(variant: StatusAlertVariant): React.ReactNode {
  if (variant === 'destructive') return <AlertCircleIcon />
  if (variant === 'success') return <CircleCheckIcon />
  if (variant === 'warning') return <TriangleAlertIcon />
  return null
}

function StatusAlert({
  variant = 'default',
  icon,
  title,
  description,
  className,
}: StatusAlertProps) {
  return (
    <Alert variant={variant} className={className}>
      {icon ?? defaultIcon(variant)}
      {title ? <AlertTitle>{title}</AlertTitle> : null}
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  )
}

export { StatusAlert }
export type { StatusAlertProps }
