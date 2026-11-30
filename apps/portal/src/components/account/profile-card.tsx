import { type Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { RoleBadge } from '@lumavault/ui/components/ui/custom/role-badge'

export interface ProfileCardProps {
  name?: string
  email?: string
  householdName?: string
  role: Role
  isSuperAdmin: boolean
}

export function ProfileCard({
  name,
  email,
  householdName,
  role,
  isSuperAdmin,
}: ProfileCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Profile</CardTitle>
        <CardDescription>
          Your identity across all LumaVault apps.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Name</span>
          <span className="font-medium">{name}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Email</span>
          <span className="font-medium">{email}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Household</span>
          <div className="flex items-center gap-2">
            <span className="font-medium">
              {householdName ?? 'No household'}
            </span>
            {householdName ? <RoleBadge role={role} /> : null}
            {isSuperAdmin ? <Badge>Super-Admin</Badge> : null}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
