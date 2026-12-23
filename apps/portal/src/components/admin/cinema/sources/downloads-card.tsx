import * as React from 'react'
import {
  CinemaSourcesService,
  type DownloadJob,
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
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@lumavault/ui/components/ui/tabs'
import { DataTable } from '@lumavault/ui/data-table'
import { createConnectQueryKey, useQueryClient } from '@lumavault/ui/rpc'
import { useShortcutAction } from '@lumavault/ui/shortcuts'
import { CancelDownloadDialog } from '#/components/admin/cinema/sources/cancel-download-dialog'
import { CopyQueueList } from '#/components/admin/cinema/sources/copy-queue-list'
import { DownloadJobSheet } from '#/components/admin/cinema/sources/download-job-sheet'
import {
  createDownloadJobsColumns,
  DOWNLOAD_JOBS_HIDDEN_COLUMNS,
  DOWNLOAD_STATUS_OPTIONS,
} from '#/components/admin/cinema/sources/download-jobs-columns'
import {
  buildCopyQueue,
  buildQueueTiers,
  buildWorkerSlots,
  type EnrichedJob,
  type QueuedJobEntry,
} from '#/components/admin/cinema/sources/download-queue-model'
import { QueueTierList } from '#/components/admin/cinema/sources/queue-tier-list'
import { useActiveJobMedia } from '#/components/admin/cinema/sources/use-active-job-media'
import { useDownloadStats } from '#/components/admin/cinema/sources/use-download-stats'
import {
  WorkerInfoDialog,
  WorkerSlotDialog,
  type InspectedJob,
} from '#/components/admin/cinema/sources/worker-slot-dialog'
import { WorkerSlotsPanel } from '#/components/admin/cinema/sources/worker-slots-panel'
import {
  ActivityIcon,
  DownloadIcon,
  HistoryIcon,
  ServerCogIcon,
} from 'lucide-react'

type DownloadsView = 'live' | 'history'

interface DownloadsCardProps {
  /** The open history page. */
  jobs: DownloadJob[]
  /** Every running job and the front of the queue, for the live view. */
  activeJobs: DownloadJob[]
  /** The live view is still loading. */
  isPending: boolean
  /** The history page is still loading. Shown inside the table, so its search box stays. */
  historyIsPending: boolean
  /** The live view failed to load. */
  errorMessage: string | undefined
  /** The history page failed to load. Shown inside the table, so its search box stays. */
  historyErrorMessage: string | undefined
  /** Search text the server matches against the job's title. */
  query: string
  onQueryChange: (query: string) => void
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
}

export function DownloadsCard({
  jobs,
  activeJobs,
  isPending,
  historyIsPending,
  errorMessage,
  historyErrorMessage,
  query,
  onQueryChange,
  hasPrevious,
  nextPageToken,
  onPrevious,
  onNext,
}: DownloadsCardProps) {
  const queryClient = useQueryClient()
  const [cancelJob, setCancelJob] = React.useState<DownloadJob | null>(null)
  const [openJob, setOpenJob] = React.useState<DownloadJob | null>(null)
  const [inspectedTarget, setInspectedTarget] = React.useState<{
    jobId: string
    slotNumber?: number
    queuePosition?: number
    fallback: EnrichedJob
  } | null>(null)
  const [workerInfoOpen, setWorkerInfoOpen] = React.useState(false)
  const [view, setView] = React.useState<DownloadsView>('live')
  const isReady = !isPending && !errorMessage
  const cardRef = React.useRef<HTMLDivElement>(null)

  function showView(next: DownloadsView) {
    setView(next)
    cardRef.current?.scrollIntoView?.({ block: 'nearest' })
  }

  useShortcutAction({
    id: 'admin.cinema.downloads.live',
    label: 'Show live downloads',
    group: 'Actions',
    icon: ActivityIcon,
    keywords: ['queue', 'workers', 'slots'],
    enabled: isReady && view !== 'live',
    run: () => showView('live'),
  })
  useShortcutAction({
    id: 'admin.cinema.downloads.history',
    label: 'Show download history',
    group: 'Actions',
    icon: HistoryIcon,
    keywords: ['jobs', 'finished', 'failed'],
    enabled: isReady && view !== 'history',
    run: () => showView('history'),
  })
  useShortcutAction({
    id: 'admin.cinema.downloads.workers',
    label: 'Show downloader worker pool',
    group: 'Actions',
    icon: ServerCogIcon,
    keywords: ['workers', 'slots', 'downloader'],
    enabled: isReady,
    run: () => setWorkerInfoOpen(true),
  })

  const columns = React.useMemo(
    () =>
      createDownloadJobsColumns({ onOpen: setOpenJob, onCancel: setCancelJob }),
    [],
  )

  // The Portal's one live stats stream: the slot panel, worker dialog, and job sheet read it.
  const liveStats = useDownloadStats()
  const activeMedia = useActiveJobMedia(activeJobs)
  const copyQueue = React.useMemo(
    () =>
      buildCopyQueue(
        liveStats.downloader?.copyQueue ?? [],
        activeMedia.byJobId,
      ),
    [liveStats.downloader, activeMedia.byJobId],
  )
  const { slots, tiers } = React.useMemo(() => {
    const copying = new Set(copyQueue.map(({ entry }) => entry.jobId))
    const notCopying = ({ job }: EnrichedJob) => !copying.has(job.id)
    return {
      slots: buildWorkerSlots(
        activeMedia.downloading.filter(notCopying),
        liveStats.slotCount,
      ),
      tiers: buildQueueTiers(activeMedia.queued.filter(notCopying)),
    }
  }, [
    copyQueue,
    activeMedia.downloading,
    activeMedia.queued,
    liveStats.slotCount,
  ])
  const nextQueued = React.useMemo(() => {
    // A job waiting for its torrent keeps its place, but the jobs behind it start first.
    for (const { items } of tiers) {
      const next = items.find(({ job }) => !job.waitingForTorrent)
      if (next) {
        return next
      }
    }
    return null
  }, [tiers])

  const activeCount = activeMedia.downloading.length + activeMedia.queued.length

  // Follows the list's refreshes so the open job's step and progress stay current.
  const shownJob = openJob
    ? (activeJobs.find((job) => job.id === openJob.id) ??
      jobs.find((job) => job.id === openJob.id) ??
      openJob)
    : null

  const inspectedJob: InspectedJob | null = React.useMemo(() => {
    if (!inspectedTarget) return null
    const live = activeMedia.byJobId.get(inspectedTarget.jobId)
    if (live) {
      return {
        entry: live,
        slotNumber: inspectedTarget.slotNumber,
        queuePosition: inspectedTarget.queuePosition,
      }
    }
    const latest =
      activeJobs.find((job) => job.id === inspectedTarget.jobId) ??
      jobs.find((job) => job.id === inspectedTarget.jobId)
    return {
      entry: latest
        ? { ...inspectedTarget.fallback, job: latest }
        : inspectedTarget.fallback,
      slotNumber: inspectedTarget.slotNumber,
      queuePosition: inspectedTarget.queuePosition,
    }
  }, [inspectedTarget, activeMedia.byJobId, activeJobs, jobs])

  function refreshJobs() {
    void queryClient.invalidateQueries({
      queryKey: createConnectQueryKey({
        schema: CinemaSourcesService.method.listDownloadJobs,
        cardinality: 'finite',
      }),
    })
  }

  function handleInspectSlot(entry: EnrichedJob, slotNumber: number) {
    setInspectedTarget({
      jobId: entry.job.id,
      slotNumber,
      fallback: entry,
    })
  }

  function handleInspectQueued(entry: QueuedJobEntry) {
    setInspectedTarget({
      jobId: entry.job.id,
      queuePosition: entry.queuePosition,
      fallback: entry,
    })
  }

  return (
    <Card ref={cardRef}>
      <CardHeader>
        <CardTitle>Downloads</CardTitle>
        <CardDescription>
          Live worker slots, priority queue, and download history. Each job
          tries up to three candidates before it shows as unavailable.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : errorMessage ? (
          <StatusAlert variant="destructive" description={errorMessage} />
        ) : (
          <Tabs
            value={view}
            onValueChange={(next) => setView(next as DownloadsView)}
            className="gap-4"
          >
            <TabsList>
              <TabsTrigger value="live">
                <ActivityIcon data-icon="inline-start" />
                Live
                <Badge
                  variant={activeCount > 0 ? 'default' : 'secondary'}
                  className="lv-num ml-0.5 h-4 px-1.5 text-[10px]"
                >
                  {activeCount}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="history">
                <HistoryIcon data-icon="inline-start" />
                History
                <Badge
                  variant="secondary"
                  className="lv-num ml-0.5 h-4 px-1.5 text-[10px]"
                >
                  {jobs.length}
                </Badge>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="live" className="flex flex-col gap-6">
              <WorkerSlotsPanel
                slots={slots}
                downloader={liveStats.downloader}
                liveJobs={liveStats.jobs}
                nextQueued={nextQueued}
                onInspectWorker={() => setWorkerInfoOpen(true)}
                onInspectSlot={handleInspectSlot}
                onOpenTimeline={setOpenJob}
                onCancel={setCancelJob}
              />
              <CopyQueueList
                rows={copyQueue}
                downloaderKnown={liveStats.downloader !== undefined}
                liveJobs={liveStats.jobs}
                onOpenTimeline={setOpenJob}
                onCancel={setCancelJob}
              />
              <QueueTierList
                tiers={tiers}
                onInspect={handleInspectQueued}
                onCancel={setCancelJob}
              />
            </TabsContent>

            <TabsContent value="history">
              <DataTable
                title="Download history"
                rowNoun={{ singular: 'download', plural: 'downloads' }}
                columns={columns}
                data={historyErrorMessage ? [] : jobs}
                getRowId={(row) => row.id}
                initialColumnVisibility={DOWNLOAD_JOBS_HIDDEN_COLUMNS}
                serverSearch={{
                  query,
                  onQueryChange,
                  placeholder: 'Search download titles',
                  shortcut: {
                    id: 'admin.cinema.downloads.search',
                    label: 'Search download history',
                  },
                }}
                onRowOpen={setOpenJob}
                facetedFilterInformation={{
                  columnId: 'status',
                  title: 'Status',
                  options: DOWNLOAD_STATUS_OPTIONS,
                }}
                emptyState={
                  historyIsPending ? (
                    <div className="flex flex-col gap-2">
                      <Skeleton className="h-10 w-full" />
                      <Skeleton className="h-10 w-full" />
                    </div>
                  ) : historyErrorMessage ? (
                    <StatusAlert
                      variant="destructive"
                      description={historyErrorMessage}
                    />
                  ) : query ? (
                    <EmptyState
                      icon={<DownloadIcon />}
                      title="No matching downloads"
                      description={`No download title matched "${query}".`}
                    />
                  ) : (
                    <EmptyState
                      icon={<DownloadIcon />}
                      title="No downloads yet."
                      description="Titles viewers request from a source show up here."
                    />
                  )
                }
                emptyMessage="No downloads with this status on this page."
                cursorPagination={{
                  hasPrevious,
                  nextPageToken,
                  onPrevious,
                  onNext,
                }}
              />
            </TabsContent>
          </Tabs>
        )}
      </CardContent>
      <WorkerSlotDialog
        inspected={inspectedJob}
        live={
          inspectedJob
            ? liveStats.jobs.get(inspectedJob.entry.job.id)
            : undefined
        }
        onClose={() => setInspectedTarget(null)}
        onOpenTimeline={setOpenJob}
        onCancel={setCancelJob}
      />
      <WorkerInfoDialog
        open={workerInfoOpen}
        onClose={() => setWorkerInfoOpen(false)}
        slots={slots}
        downloader={liveStats.downloader}
        tiers={tiers}
      />
      <DownloadJobSheet
        job={shownJob}
        live={shownJob ? liveStats.jobs.get(shownJob.id) : undefined}
        onClose={() => setOpenJob(null)}
      />
      <CancelDownloadDialog
        job={cancelJob}
        onCancelled={refreshJobs}
        onClose={() => setCancelJob(null)}
      />
    </Card>
  )
}
