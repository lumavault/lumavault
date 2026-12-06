import { type Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from '@lumavault/ui/components/ui/avatar'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { Card, CardContent } from '@lumavault/ui/components/ui/card'
import { roleLabel } from '@lumavault/ui/household'
import { copyText } from '@lumavault/ui/lib/clipboard'
import { initialsFor } from '#/lib/format'
import { CopyIcon, HouseIcon, ShieldCheckIcon } from 'lucide-react'

export interface ProfileCardProps {
  name?: string
  email?: string
  imageUrl?: string
  householdName?: string
  role: Role
  isSuperAdmin: boolean
}

export function ProfileCard({
  name,
  email,
  imageUrl,
  householdName,
  role,
  isSuperAdmin,
}: ProfileCardProps) {
  async function handleCopyEmail() {
    if (!email) return
    await copyText(email, { success: 'Email copied.' })
  }

  return (
    <Card className="relative">
      {/* A faint wash of the brand gradient, the one loud touch on this page. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-linear-to-r from-primary/15 via-indigo-500/10 to-transparent"
      />
      <CardContent className="relative flex flex-col gap-4 sm:flex-row sm:items-center">
        <Avatar className="size-16 shadow-lg ring-4 shadow-primary/10 ring-card">
          {imageUrl ? <AvatarImage src={imageUrl} alt="" /> : null}
          <AvatarFallback className="lv-brand-mark text-lg font-semibold text-primary-foreground">
            {initialsFor(name, email)}
          </AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="truncate text-base font-semibold">
            {name || 'Your profile'}
          </h2>
          {email ? (
            <div className="flex min-w-0 items-center gap-1 text-muted-foreground">
              <span className="truncate">{email}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Copy email"
                onClick={() => void handleCopyEmail()}
              >
                <CopyIcon />
              </Button>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <Badge variant="outline">
              <HouseIcon data-icon="inline-start" />
              {householdName ?? 'No household'}
            </Badge>
            {householdName ? (
              <Badge variant="secondary">{roleLabel(role)}</Badge>
            ) : null}
            {isSuperAdmin ? (
              <Badge>
                <ShieldCheckIcon data-icon="inline-start" />
                Super-Admin
              </Badge>
            ) : null}
          </div>
        </div>
        <p className="text-[0.625rem] text-muted-foreground sm:max-w-36 sm:self-end sm:text-right">
          Your identity across all LumaVault apps.
        </p>
      </CardContent>
    </Card>
  )
}
