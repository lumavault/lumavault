import * as React from 'react'
import {
  CinemaSourcesService,
  DownloadStep,
  RequestMode,
  type DownloadJob,
  type LiveDownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@lumavault/ui/components/ui/accordion'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Progress } from '@lumavault/ui/components/ui/progress'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@lumavault/ui/components/ui/sheet'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useQuery } from '@lumavault/ui/rpc'
import { CheckSourcesPanel } from '#/components/admin/cinema/sources/check-sources-panel'
import { FETCH_DONE_STEPS } from '#/components/admin/cinema/sources/constants'
import {
  isActive,
  jobMode,
  jobTimings,
} from '#/components/admin/cinema/sources/download-job-history'
import {
  MODE_LABELS,
  PRIORITY_LABELS,
  rankingClassOf,
  STEP_LABELS,
} from '#/components/admin/cinema/sources/download-job-labels'
import { DownloadJobLive } from '#/components/admin/cinema/sources/download-job-live'
import { DownloadJobTimeline } from '#/components/admin/cinema/sources/download-job-timeline'
import { DownloadJobTimings } from '#/components/admin/cinema/sources/download-job-timings'
import {
  JobProgress,
  JobStatusBadge,
} from '#/components/admin/cinema/sources/download-jobs-columns'
import { isDownloadingJob } from '#/components/admin/cinema/sources/download-queue-model'
import { JobRequestDetails } from '#/components/admin/cinema/sources/job-request-details'
import { runningJobProgress } from '#/components/admin/cinema/sources/running-job-progress'
import { rpcErrorMessage } from '#/lib/format'

const EVENTS_REFRESH_MS = 5000
// The one section open when the sheet opens.
const TIMINGS_SECTION = 'timings'

function Section({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  )
}

// A running job's bar: its download, conversion, or saving, with speed and time left.
function RunningProgress({
  job,
  live,
}: {
  job: DownloadJob
  live: LiveDownloadJob | undefined
}) {
  const { percent, label, detail } = runningJobProgress(job, live)
  return (
    <div className="flex flex-col gap-1">
      {percent === null ? null : (
        <Progress value={percent} aria-label={`${job.displayTitle} progress`} />
      )}
      <span className="lv-num text-xs text-muted-foreground">
        {detail ? `${label} · ${detail}` : label}
      </span>
    </div>
  )
}

interface DownloadJobSheetProps {
  /** Job to show. The sheet is open while this is set. */
  job: DownloadJob | null
  /** The job's live stats from the admin stream, unset until the download reports them. */
  live: LiveDownloadJob | undefined
  onClose: () => void
}

/** A download job's step, progress, timings, and everything recorded about it. */
export function DownloadJobSheet({
  job,
  live,
  onClose,
}: DownloadJobSheetProps) {
  return (
    <Sheet open={job !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
        {job ? <JobDetail job={job} live={live} /> : null}
      </SheetContent>
    </Sheet>
  )
}

function JobDetail({
  job,
  live,
}: {
  job: DownloadJob
  live: LiveDownloadJob | undefined
}) {
  const active = isActive(job)
  const showLive =
    isDownloadingJob(job) &&
    (live?.stats !== undefined || !FETCH_DONE_STEPS.has(job.step))
  const eventsQuery = useQuery(
    CinemaSourcesService.method.getDownloadJobEvents,
    { jobId: job.id },
    { refetchInterval: active ? EVENTS_REFRESH_MS : false },
  )
  const events = eventsQuery.data?.events ?? []
  const mode = jobMode(events)
  const ownClass = rankingClassOf(job.kind, mode)
  // Spans still running end at the time of the latest fetch.
  const now = eventsQuery.dataUpdatedAt || Date.now()

  return (
    <>
      <SheetHeader>
        <SheetTitle>{job.displayTitle}</SheetTitle>
        <SheetDescription>
          {mode === RequestMode.UNSPECIFIED ? '' : `${MODE_LABELS[mode]}, `}
          {PRIORITY_LABELS[job.priority]} priority
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-6 px-4 pb-6">
        <div className="flex flex-wrap items-center gap-3">
          <JobStatusBadge status={job.status} />
          {job.step === DownloadStep.UNSPECIFIED ? null : (
            <span>{STEP_LABELS[job.step]}</span>
          )}
          <div className="min-w-48 flex-1">
            {isDownloadingJob(job) ? (
              <RunningProgress job={job} live={live} />
            ) : (
              <JobProgress job={job} />
            )}
          </div>
        </div>
        {job.error ? (
          <StatusAlert variant="destructive" description={job.error} />
        ) : null}
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Request</h3>
          <JobRequestDetails job={job} />
        </div>
        {showLive ? (
          <Section title="Live">
            <DownloadJobLive live={live} />
          </Section>
        ) : null}

        {eventsQuery.isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : eventsQuery.error ? (
          <StatusAlert
            variant="destructive"
            description={rpcErrorMessage(
              eventsQuery.error,
              'Could not load this job’s history.',
            )}
          />
        ) : null}
        <Accordion multiple defaultValue={[TIMINGS_SECTION]}>
          {eventsQuery.data ? (
            <>
              <AccordionItem value={TIMINGS_SECTION}>
                <AccordionTrigger className="text-sm">Timings</AccordionTrigger>
                <AccordionContent>
                  <DownloadJobTimings timings={jobTimings(job, events, now)} />
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="timeline">
                <AccordionTrigger className="text-sm">
                  Timeline
                </AccordionTrigger>
                <AccordionContent>
                  <DownloadJobTimeline events={events} />
                </AccordionContent>
              </AccordionItem>
            </>
          ) : null}
          <AccordionItem value="sources">
            <AccordionTrigger className="text-sm">
              Check sources
            </AccordionTrigger>
            {/* Stays mounted, so closing the section keeps the last check's results. */}
            <AccordionContent keepMounted>
              {/* Starts over at the job's class once its log says what its mode is. */}
              <CheckSourcesPanel
                key={ownClass.key}
                jobId={job.id}
                initialClass={ownClass}
              />
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </div>
    </>
  )
}
