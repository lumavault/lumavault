import type { DownloadJob } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  audioLabel,
  qualityTargetLabel,
  requestTypeDetail,
} from '#/components/admin/cinema/sources/download-job-request'
import { isAutomaticJob } from '#/components/admin/cinema/sources/download-queue-model'

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  )
}

/** What a download job is after: its type, quality target, audio language, and who asked. */
export function JobRequestDetails({ job }: { job: DownloadJob }) {
  return (
    <dl aria-label="Request" className="flex flex-col gap-1.5 text-xs">
      <Row label="Type" value={requestTypeDetail(job)} />
      <Row
        label="Quality target"
        // A job ranked before targets were saved has offers but no target.
        value={
          qualityTargetLabel(job) ||
          (job.candidates.length === 0 ? 'Not ranked' : '—')
        }
      />
      <Row label="Audio" value={audioLabel(job)} />
      {isAutomaticJob(job) ? null : (
        <Row label="Asked by" value={job.requesterNames.join(', ') || '—'} />
      )}
    </dl>
  )
}
