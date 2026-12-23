import type * as React from 'react'
import {
  CopyKind,
  type GetCopyStatsResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { StatStrip } from '@lumavault/ui/components/ui/custom/stat-strip'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { LayersIcon } from 'lucide-react'

const COPY_KIND_LABELS: Record<CopyKind, string> = {
  [CopyKind.UNSPECIFIED]: 'Unknown',
  [CopyKind.H264_1080P]: '1080p',
  [CopyKind.H264_720P]: '720p',
  [CopyKind.H264_480P]: '480p',
  [CopyKind.HEVC_4K]: '4K HEVC',
  [CopyKind.HEVC_1080P]: '1080p HEVC',
  [CopyKind.HEVC_720P]: '720p HEVC',
}

interface CopiesCardProps {
  stats: GetCopyStatsResponse | undefined
  isPending: boolean
  errorMessage: string | undefined
}

/** The quality copies the library still wants, the ones that failed, and what they cost. */
export function CopiesCard({
  stats,
  isPending,
  errorMessage,
}: CopiesCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Quality copies</CardTitle>
        <CardDescription>
          Smaller versions of each title, for weak connections and browsers.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <Skeleton className="h-16 w-full" />
        ) : errorMessage ? (
          <StatusAlert variant="destructive" description={errorMessage} />
        ) : stats ? (
          <CopyStats stats={stats} />
        ) : null}
      </CardContent>
    </Card>
  )
}

function CopyStats({ stats }: { stats: GetCopyStatsResponse }) {
  const { waitingTitles, uncheckedTitles, copyBytes, failed } = stats
  const heldBack = stats.dolbyVision5Titles
  if (
    waitingTitles === 0 &&
    uncheckedTitles === 0 &&
    copyBytes === 0n &&
    failed.length === 0 &&
    heldBack.length === 0
  ) {
    return (
      <EmptyState
        icon={<LayersIcon />}
        title="No copies yet"
        description="Copies appear here once titles are in the library."
      />
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <StatStrip
        items={[
          { label: 'Titles waiting', value: waitingTitles },
          {
            label: 'Failed',
            value: failed.length,
            tone: failed.length > 0 ? 'danger' : 'default',
          },
          { label: 'Space used', value: formatBytes(copyBytes) },
        ]}
        note={
          uncheckedTitles > 0
            ? `${uncheckedTitles} ${uncheckedTitles === 1 ? 'title' : 'titles'} not checked yet`
            : undefined
        }
      />
      {failed.length > 0 ? (
        <TitleList title="Failed copies">
          {failed.map(({ displayTitle, kinds }, index) => (
            <li
              key={index}
              className="flex items-center justify-between gap-3 px-3 py-2"
            >
              <span className="min-w-0 truncate">{displayTitle}</span>
              <span className="flex shrink-0 gap-1">
                {kinds.map((kind) => (
                  <Badge key={kind} variant="outline">
                    {COPY_KIND_LABELS[kind]}
                  </Badge>
                ))}
              </span>
            </li>
          ))}
        </TitleList>
      ) : null}
      {heldBack.length > 0 ? (
        <TitleList
          title="Dolby Vision 5, no copies made"
          description="Plays on Apple devices only."
        >
          {heldBack.map((displayTitle, index) => (
            <li key={index} className="truncate px-3 py-2">
              {displayTitle}
            </li>
          ))}
        </TitleList>
      ) : null}
    </div>
  )
}

function TitleList({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        {description ? (
          <p className="text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <ul className="max-h-64 divide-y overflow-y-auto rounded-md border text-sm">
        {children}
      </ul>
    </section>
  )
}
