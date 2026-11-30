import type * as React from 'react'
import { Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge, type badgeVariants } from '#components/ui/badge'
import { roleLabel } from '#household'
import type { VariantProps } from 'class-variance-authority'

type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>['variant']>

export function roleBadgeVariant(role: Role): BadgeVariant {
  switch (role) {
    case Role.OWNER:
      return 'default'
    case Role.ADMIN:
      return 'secondary'
    case Role.MEMBER:
    default:
      return 'outline'
  }
}

export type RoleBadgeProps = Omit<
  React.ComponentProps<typeof Badge>,
  'children' | 'role'
> & {
  role: Role
}

export function RoleBadge({ role, variant, ...props }: RoleBadgeProps) {
  return (
    <Badge variant={variant ?? roleBadgeVariant(role)} {...props}>
      {roleLabel(role)}
    </Badge>
  )
}
