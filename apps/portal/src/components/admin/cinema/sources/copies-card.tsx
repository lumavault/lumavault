import type * as React from 'react'
import type { GetCopyStatsResponse } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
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
import { COPY_KIND_LABELS } from '#/components/admin/cinema/sources/download-job-labels'
import { LayersIcon } from 'lucide-react'

interface CopiesCardProps {
  stats: GetCopyStatsResponse | undefined
  isPending: boolean
  errorMessage: string | undefined
}

/**
 * The quality copies the library still wants, the ones that failed, and what they cost, with how
 * far its stereo fallbacks are.
 */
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
  const stereoWaiting = stats.stereoFallbackWaitingTracks
  const stereoFailed = stats.stereoFallbackFailedTracks
  const hasStereoCounts = stereoWaiting > 0 || stereoFailed > 0
  if (
    waitingTitles === 0 &&
    uncheckedTitles === 0 &&
    copyBytes === 0n &&
    failed.length === 0 &&
    heldBack.length === 0 &&
    !hasStereoCounts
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
      {hasStereoCounts ? (
        <CardSection
          title="Stereo fallbacks"
          description="Stereo versions of surround audio tracks, for TVs that cannot play surround sound."
        >
          <StatStrip
            items={[
              { label: 'Tracks waiting', value: stereoWaiting },
              {
                label: 'Cannot be made',
                value: stereoFailed,
                tone: stereoFailed > 0 ? 'danger' : 'default',
              },
            ]}
          />
        </CardSection>
      ) : null}
    </div>
  )
}

interface CardSectionProps {
  title: string
  description?: string
  children: React.ReactNode
}

function CardSection({ title, description, children }: CardSectionProps) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        {description ? (
          <p className="text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children}
    </section>
  )
}

function TitleList({ children, ...section }: CardSectionProps) {
  return (
    <CardSection {...section}>
      <ul className="max-h-64 divide-y overflow-y-auto rounded-md border text-sm">
        {children}
      </ul>
    </CardSection>
  )
}
