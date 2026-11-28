import type { HouseholdSummary } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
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
import {
  computeStorageSummary,
  formatBytes,
  formatStorageCap,
} from '@lumavault/ui/lib/format-bytes'
import { SlidersHorizontalIcon } from 'lucide-react'

export interface HouseholdsTableProps {
  households: readonly HouseholdSummary[]
  onEdit: (summary: HouseholdSummary) => void
}

export function HouseholdsTable({ households, onEdit }: HouseholdsTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Household</TableHead>
          <TableHead>Owner</TableHead>
          <TableHead>Storage</TableHead>
          <TableHead>Apps</TableHead>
          <TableHead>Members</TableHead>
          <TableHead className="text-right">Action</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {households.map((item) => {
          const house = item.household
          if (!house) return null
          const capBytes = house.allowance?.storageCapBytes ?? 0n
          const summary = item.usage
            ? computeStorageSummary(item.usage, capBytes)
            : null

          return (
            <TableRow key={house.id}>
              <TableCell className="font-medium">{house.name}</TableCell>
              <TableCell>
                <div className="flex flex-col">
                  <span>{item.owner?.name ?? '—'}</span>
                  <span className="text-xs text-muted-foreground">
                    {item.owner?.email ?? ''}
                  </span>
                </div>
              </TableCell>
              <TableCell>
                <div className="flex flex-col gap-1">
                  <span>
                    {summary
                      ? `${formatBytes(summary.usedBytes)} / ${formatStorageCap(capBytes)}`
                      : formatStorageCap(capBytes)}
                  </span>
                  {summary?.isOverCap ? (
                    <Badge variant="destructive" className="w-fit">
                      Over cap
                    </Badge>
                  ) : summary && summary.reservedBytes > 0n ? (
                    <span className="text-xs text-muted-foreground">
                      {formatBytes(summary.reservedBytes)} reserved
                    </span>
                  ) : null}
                </div>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  {(house.allowance?.enabledApps ?? []).map((app) => (
                    <Badge key={app} variant="secondary">
                      {appLabel(app)}
                    </Badge>
                  ))}
                </div>
              </TableCell>
              <TableCell>
                {item.memberCount} / {house.allowance?.memberLimit ?? 0}
                {item.pendingInviteCount > 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    (+{item.pendingInviteCount} pending)
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-right">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onEdit(item)}
                >
                  <SlidersHorizontalIcon data-icon="inline-start" />
                  Edit allowance
                </Button>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
