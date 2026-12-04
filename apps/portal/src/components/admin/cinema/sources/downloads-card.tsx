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
import { CancelDownloadDialog } from '#/components/admin/cinema/sources/cancel-download-dialog'
import { DownloadJobSheet } from '#/components/admin/cinema/sources/download-job-sheet'
import {
  createDownloadJobsColumns,
  DOWNLOAD_STATUS_OPTIONS,
} from '#/components/admin/cinema/sources/download-jobs-columns'
import {
  buildQueueTiers,
  buildWorkerSlots,
  type EnrichedJob,
  type QueuedJobEntry,
} from '#/components/admin/cinema/sources/download-queue-model'
import { QueueTierList } from '#/components/admin/cinema/sources/queue-tier-list'
import { useActiveJobMedia } from '#/components/admin/cinema/sources/use-active-job-media'
import {
  WorkerInfoDialog,
  WorkerSlotDialog,
  type InspectedJob,
} from '#/components/admin/cinema/sources/worker-slot-dialog'
import { WorkerSlotsPanel } from '#/components/admin/cinema/sources/worker-slots-panel'
import { ActivityIcon, DownloadIcon, HistoryIcon } from 'lucide-react'

interface DownloadsCardProps {
  jobs: DownloadJob[]
  isPending: boolean
  errorMessage: string | undefined
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
}

export function DownloadsCard({
  jobs,
  isPending,
  errorMessage,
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

  const columns = React.useMemo(
    () =>
      createDownloadJobsColumns({ onOpen: setOpenJob, onCancel: setCancelJob }),
    [],
  )

  const activeMedia = useActiveJobMedia(jobs)
  const slots = React.useMemo(
    () => buildWorkerSlots(activeMedia.downloading),
    [activeMedia.downloading],
  )
  const tiers = React.useMemo(
    () => buildQueueTiers(activeMedia.queued),
    [activeMedia.queued],
  )
  const nextQueued = React.useMemo(() => {
    for (const group of tiers) {
      if (group.items.length > 0) {
        return group.items[0]!
      }
    }
    return null
  }, [tiers])

  const activeCount = activeMedia.downloading.length + activeMedia.queued.length

  // Follows the list's refreshes so the open job's step and progress stay current.
  const shownJob = openJob
    ? (jobs.find((job) => job.id === openJob.id) ?? openJob)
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
    const latest = jobs.find((job) => job.id === inspectedTarget.jobId)
    return {
      entry: latest
        ? { ...inspectedTarget.fallback, job: latest }
        : inspectedTarget.fallback,
      slotNumber: inspectedTarget.slotNumber,
      queuePosition: inspectedTarget.queuePosition,
    }
  }, [inspectedTarget, activeMedia.byJobId, jobs])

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
    <Card>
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
          <Tabs defaultValue="live" className="gap-4">
            <TabsList>
              <TabsTrigger value="live">
                <ActivityIcon data-icon="inline-start" />
                Live
                <Badge
                  variant={activeCount > 0 ? 'default' : 'secondary'}
                  className="ml-0.5 h-4 px-1.5 text-[10px] tabular-nums"
                >
                  {activeCount}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="history">
                <HistoryIcon data-icon="inline-start" />
                History
                <Badge
                  variant="secondary"
                  className="ml-0.5 h-4 px-1.5 text-[10px] tabular-nums"
                >
                  {jobs.length}
                </Badge>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="live" className="flex flex-col gap-6">
              <WorkerSlotsPanel
                slots={slots}
                nextQueued={nextQueued}
                onInspectWorker={() => setWorkerInfoOpen(true)}
                onInspectSlot={handleInspectSlot}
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
                columns={columns}
                data={jobs}
                getRowId={(row) => row.id}
                facetedFilterInformation={{
                  columnId: 'status',
                  title: 'Status',
                  options: DOWNLOAD_STATUS_OPTIONS,
                }}
                emptyState={
                  <EmptyState
                    icon={<DownloadIcon />}
                    title="No downloads yet."
                  />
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
        onClose={() => setInspectedTarget(null)}
        onOpenTimeline={setOpenJob}
        onCancel={setCancelJob}
      />
      <WorkerInfoDialog
        open={workerInfoOpen}
        onClose={() => setWorkerInfoOpen(false)}
        slots={slots}
        tiers={tiers}
      />
      <DownloadJobSheet job={shownJob} onClose={() => setOpenJob(null)} />
      <CancelDownloadDialog
        job={cancelJob}
        onCancelled={refreshJobs}
        onClose={() => setCancelJob(null)}
      />
    </Card>
  )
}
