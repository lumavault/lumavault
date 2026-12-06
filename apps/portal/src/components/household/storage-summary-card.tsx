import type * as React from 'react'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { StackedBar } from '@lumavault/ui/components/ui/custom/stacked-bar'
import {
  computeStorageSummary,
  formatBytes,
  formatStorageCap,
  type StorageUsageInput,
} from '@lumavault/ui/lib/format-bytes'
import { HardDriveIcon } from 'lucide-react'

import { NEAR_CAP_PERCENT } from './constants'

export interface StorageSummaryCardProps {
  usage: StorageUsageInput
  capBytes: bigint
  title?: string
  detailed?: boolean
  footer?: React.ReactNode
}

export function StorageSummaryCard({
  usage,
  capBytes,
  title = 'Household Storage',
  detailed = false,
  footer,
}: StorageSummaryCardProps) {
  const summary = computeStorageSummary(usage, capBytes)
  const isNearCap =
    !summary.isUnlimited &&
    !summary.isOverCap &&
    summary.percentUsed >= NEAR_CAP_PERCENT

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex size-7 items-center justify-center rounded-md bg-muted text-muted-foreground"
            >
              <HardDriveIcon className="size-4" />
            </span>
            <CardTitle>{title}</CardTitle>
          </div>
          {summary.isOverCap ? (
            <Badge variant="destructive" className="lv-num">
              {detailed
                ? `Over cap by ${formatBytes(summary.overCapBytes)}`
                : 'Over cap'}
            </Badge>
          ) : summary.isUnlimited ? (
            <Badge variant="secondary">Unlimited</Badge>
          ) : (
            <Badge
              variant="secondary"
              className={
                isNearCap
                  ? 'lv-num bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'lv-num'
              }
            >
              {Math.round(summary.percentUsed)}% used
            </Badge>
          )}
        </div>
        <CardDescription className="lv-num">
          {detailed ? (
            <>
              {formatBytes(summary.usedBytes)} used ·{' '}
              {formatBytes(summary.reservedBytes)} reserved ·{' '}
              {summary.isUnlimited
                ? 'Unlimited cap'
                : `${formatBytes(summary.remainingBytes)} remaining of ${formatStorageCap(summary.capBytes)}`}
            </>
          ) : (
            <>
              {formatBytes(summary.usedBytes)} used
              {summary.reservedBytes > 0n
                ? ` (${formatBytes(summary.reservedBytes)} reserved)`
                : ''}{' '}
              of {formatStorageCap(summary.capBytes)}
            </>
          )}
        </CardDescription>
      </CardHeader>
      {!summary.isUnlimited ? (
        <CardContent>
          <StackedBar
            aria-label={`${Math.round(summary.percentUsed)}% of the storage cap allocated`}
            max={summary.capBytes}
            formatValue={formatBytes}
            className="lv-num"
            segments={[
              { label: 'Used', value: summary.usedBytes },
              { label: 'Reserved', value: summary.reservedBytes },
            ]}
          />
        </CardContent>
      ) : null}
      {footer ? <CardFooter>{footer}</CardFooter> : null}
    </Card>
  )
}
