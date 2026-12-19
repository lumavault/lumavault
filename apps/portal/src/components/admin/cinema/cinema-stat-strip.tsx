import type * as React from 'react'
import {
  DownloadJobStatus,
  type DownloadJob,
  type LibraryStorage,
  type Source,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  StatStrip,
  type StatItem,
} from '@lumavault/ui/components/ui/custom/stat-strip'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { cn } from '@lumavault/ui/lib/utils'
import {
  STORAGE_EVICTION_START_PERCENT,
  STORAGE_EVICTION_TARGET_PERCENT,
} from '#/components/admin/cinema/constants'
import { DownloadIcon, HardDriveIcon, PlugIcon } from 'lucide-react'

interface CinemaStatStripProps {
  storage: LibraryStorage | undefined
  /** Running and queued download jobs. */
  jobs: readonly DownloadJob[] | undefined
  /** True when more jobs are active than were loaded, so the count says it may be short. */
  jobsPartial: boolean
  sources: readonly Source[] | undefined
  isPending: boolean
}

const STORAGE_LABEL = 'Library storage'
const DOWNLOADS_LABEL = 'Active downloads'
const SOURCES_LABEL = 'Enabled sources'

/** Headline numbers under the page header, built from queries the page already runs. */
export function CinemaStatStrip({
  storage,
  jobs,
  jobsPartial,
  sources,
  isPending,
}: CinemaStatStripProps) {
  // A stat whose query failed is left out rather than shown as zero.
  const items = [
    storage
      ? storageStat(storage)
      : isPending
        ? loadingStat(STORAGE_LABEL, HardDriveIcon)
        : null,
    jobs
      ? downloadsStat(jobs)
      : isPending
        ? loadingStat(DOWNLOADS_LABEL, DownloadIcon)
        : null,
    sources
      ? sourcesStat(sources)
      : isPending
        ? loadingStat(SOURCES_LABEL, PlugIcon)
        : null,
  ].filter((item): item is StatItem => item !== null)

  if (items.length === 0) return null

  return (
    <StatStrip
      items={items}
      note={
        jobs && jobsPartial
          ? `Active downloads counts the first ${jobs.length} active jobs.`
          : undefined
      }
    />
  )
}

// The shared strip puts value inside the dd, so the detail and meter sit in the same description.
function StatValue({
  value,
  detail,
  children,
}: {
  value: React.ReactNode
  detail: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span>{value}</span>
        <span className="truncate text-xs font-normal tracking-normal text-muted-foreground">
          {detail}
        </span>
      </div>
      {children}
    </div>
  )
}

function loadingStat(
  label: string,
  icon: React.ComponentType<{ className?: string }>,
): StatItem {
  return {
    label,
    icon,
    value: <Skeleton className="my-1 h-5 w-24" />,
  }
}

function storageStat(storage: LibraryStorage): StatItem {
  const { capBytes } = storage
  const usedBytes =
    storage.storedBytes +
    storage.handUploadsInFlightBytes +
    storage.downloadsInFlightBytes
  const percent =
    capBytes !== undefined && capBytes > 0n
      ? Math.min(100, Number((usedBytes * 100n) / capBytes))
      : undefined
  const level =
    percent === undefined || percent < STORAGE_EVICTION_TARGET_PERCENT
      ? 'default'
      : percent < STORAGE_EVICTION_START_PERCENT
        ? 'warning'
        : 'danger'

  return {
    label: STORAGE_LABEL,
    icon: HardDriveIcon,
    tone: level,
    value: (
      <StatValue
        value={formatBytes(usedBytes)}
        detail={
          capBytes === undefined
            ? 'no cap set'
            : `of ${formatBytes(capBytes)} · ${percent ?? 0}%`
        }
      >
        {percent !== undefined ? (
          <div
            role="meter"
            aria-label="Library storage used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className={cn(
                'h-full rounded-full transition-[width]',
                level === 'default'
                  ? 'bg-linear-to-r from-(--brand-from) to-(--brand-to) shadow-[0_0_12px_-2px_var(--glow)]'
                  : level === 'warning'
                    ? 'bg-amber-500'
                    : 'bg-destructive',
              )}
              style={{ width: `${percent}%` }}
            />
          </div>
        ) : null}
      </StatValue>
    ),
  }
}

function downloadsStat(jobs: readonly DownloadJob[]): StatItem {
  const downloading = jobs.filter(
    (job) => job.status === DownloadJobStatus.DOWNLOADING,
  ).length
  const queued = jobs.filter(
    (job) => job.status === DownloadJobStatus.QUEUED,
  ).length

  return {
    label: DOWNLOADS_LABEL,
    icon: DownloadIcon,
    value: (
      <StatValue
        value={
          <span className="inline-flex items-center gap-2">
            {downloading + queued}
            {downloading > 0 ? (
              <span aria-hidden="true" className="relative flex size-2">
                <span className="absolute inline-flex size-full rounded-full bg-primary/60 motion-safe:animate-ping" />
                <span className="relative inline-flex size-2 rounded-full bg-primary" />
              </span>
            ) : null}
          </span>
        }
        detail={
          downloading + queued === 0
            ? 'idle'
            : `${downloading} downloading · ${queued} waiting`
        }
      />
    ),
  }
}

function sourcesStat(sources: readonly Source[]): StatItem {
  const enabled = sources.filter((source) => source.enabled).length
  const failing = sources.filter((source) => source.lastError).length

  return {
    label: SOURCES_LABEL,
    icon: PlugIcon,
    value: (
      <StatValue
        value={enabled}
        detail={
          sources.length === 0
            ? 'none added'
            : failing > 0
              ? `of ${sources.length} · ${failing} failing`
              : `of ${sources.length}`
        }
      />
    ),
  }
}
