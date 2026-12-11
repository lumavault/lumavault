import type * as React from 'react'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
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
      <Card className="shadow-lg shadow-foreground/5">
        <CardHeader>
          {/* Auth pages sit outside the portal shell, so the card title is the page heading. */}
          <h1 className="font-heading text-lg/snug font-semibold tracking-tight">
            {title}
          </h1>
          {headerAction ? <CardAction>{headerAction}</CardAction> : null}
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
