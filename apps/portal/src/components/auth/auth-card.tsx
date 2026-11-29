import type * as React from 'react'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { AuthLayout } from '#/layout/auth-layout'

export interface AuthCardProps {
  title: React.ReactNode
  description?: React.ReactNode
  headerAction?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
}

export function AuthCard({
  title,
  description,
  headerAction,
  footer,
  children,
}: AuthCardProps) {
  return (
    <AuthLayout>
      <Card>
        <CardHeader>
          {headerAction ? (
            <div className="flex items-center justify-between gap-2">
              <CardTitle>{title}</CardTitle>
              {headerAction}
            </div>
          ) : (
            <CardTitle>{title}</CardTitle>
          )}
          {description ? (
            <CardDescription>{description}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
        {footer ? <CardFooter>{footer}</CardFooter> : null}
      </Card>
    </AuthLayout>
  )
}
