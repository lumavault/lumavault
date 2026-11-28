import type { HouseholdInvite } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumavault/ui/components/ui/table'
import { appLabel } from '@lumavault/ui/household'
import { formatStorageCap } from '@lumavault/ui/lib/format-bytes'
import { formatDate } from '#/lib/format'
import { Trash2Icon } from 'lucide-react'

export interface HouseholdInvitesTableProps {
  invites: readonly HouseholdInvite[]
  onRevoke: (invite: HouseholdInvite) => void
}

export function HouseholdInvitesTable({
  invites,
  onRevoke,
}: HouseholdInvitesTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Email</TableHead>
          <TableHead>Cap</TableHead>
          <TableHead>Apps</TableHead>
          <TableHead>Seats</TableHead>
          <TableHead>Note</TableHead>
          <TableHead>Expires</TableHead>
          <TableHead className="text-right">Action</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {invites.map((invite) => (
          <TableRow key={invite.id}>
            <TableCell className="font-medium">{invite.email}</TableCell>
            <TableCell>
              {formatStorageCap(invite.allowance?.storageCapBytes ?? 0n)}
            </TableCell>
            <TableCell>
              <div className="flex flex-wrap gap-1">
                {(invite.allowance?.enabledApps ?? []).map((app) => (
                  <Badge key={app} variant="secondary">
                    {appLabel(app)}
                  </Badge>
                ))}
              </div>
            </TableCell>
            <TableCell>{invite.allowance?.memberLimit ?? '—'}</TableCell>
            <TableCell className="text-muted-foreground">
              {invite.note || '—'}
            </TableCell>
            <TableCell className="text-muted-foreground">
              {formatDate(invite.expiresAt)}
            </TableCell>
            <TableCell className="text-right">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onRevoke(invite)}
              >
                <Trash2Icon data-icon="inline-start" />
                Revoke
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
