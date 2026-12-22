import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumavault/ui/components/ui/table'
import { cn } from '@lumavault/ui/lib/utils'
import type {
  JobTimings,
  OfferStepTime,
  OfferTimings,
  Span,
} from '#/components/admin/cinema/sources/download-job-history'
import { STEP_LABELS } from '#/components/admin/cinema/sources/download-job-labels'
import { formatDurationMs } from '#/lib/format'

function spanText(span: Span): string {
  if (span.ms === null) return '—'
  const text = formatDurationMs(Math.max(0, Math.round(span.ms)))
  return span.open ? `${text}, in progress` : text
}

function msText(ms: number | null): string {
  return ms === null ? '—' : formatDurationMs(Math.max(0, Math.round(ms)))
}

function Row({
  label,
  value,
  sub = false,
}: {
  label: string
  value: string
  sub?: boolean
}) {
  return (
    <div className={cn('flex justify-between gap-4 py-1', sub && 'pl-4')}>
      <dt className={sub ? 'text-muted-foreground' : 'font-medium'}>{label}</dt>
      <dd className="lv-num">{value}</dd>
    </div>
  )
}

const OUTCOME_SUFFIX: Record<OfferTimings['outcome'], string> = {
  running: '',
  finished: '',
  failed: ', failed',
  stopped: ', stopped',
}

function offerTitle(offer: OfferTimings): string {
  const name = offer.ref ? `Offer #${offer.ref.rank + 1}` : 'Offer'
  return `${name}${OUTCOME_SUFFIX[offer.outcome]}`
}

function stepRow(row: OfferStepTime): { label: string; value: string } {
  const label =
    row.step === 'storageWait'
      ? 'Waiting for storage space'
      : STEP_LABELS[row.step]
  const stalled = row.stalledMs
    ? `, ${formatDurationMs(Math.round(row.stalledMs))} stalled`
    : ''
  return { label, value: `${spanText(row.span)}${stalled}` }
}

/**
 * How long the job took since its request, how much of that was idle, each offer's wall time
 * broken into its steps, how soon the title could be watched, and what viewers waited.
 */
export function DownloadJobTimings({ timings }: { timings: JobTimings }) {
  return (
    <div className="flex flex-col gap-3">
      <dl aria-label="Job timings" className="divide-y">
        <Row label="Total since request" value={spanText(timings.total)} />
        <Row label="Idle" value={spanText(timings.idle)} />
        <Row
          label={
            timings.servesFromLibrary ? 'Time to library' : 'Time to serve'
          }
          value={spanText(timings.toServe)}
        />
      </dl>
      <dl aria-label="Waiting in line" className="divide-y">
        <Row label="Waiting in line" value={spanText(timings.waitingInLine)} />
      </dl>
      {timings.offers.map((offer, i) => {
        const title = offerTitle(offer)
        return (
          <dl key={i} aria-label={title} className="divide-y">
            <Row label={title} value={spanText(offer.span)} />
            {offer.steps.map((row) => (
              <Row key={row.step} sub {...stepRow(row)} />
            ))}
          </dl>
        )
      })}
      {timings.viewers.length > 0 ? (
        <Table aria-label="Viewer timings">
          <TableHeader>
            <TableRow>
              <TableHead>Viewer</TableHead>
              <TableHead className="text-right">First frame</TableHead>
              <TableHead className="text-right">Time to play</TableHead>
              <TableHead className="text-right">Buffering</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {timings.viewers.map((v) => (
              <TableRow key={v.userId}>
                <TableCell>{v.name}</TableCell>
                <TableCell className="text-right lv-num">
                  {msText(v.firstFrameMs)}
                </TableCell>
                <TableCell className="text-right lv-num">
                  {msText(v.timeToPlayMs)}
                </TableCell>
                <TableCell className="text-right lv-num">
                  {v.bufferingSpells === 0
                    ? '—'
                    : `${formatDurationMs(v.bufferingMs)} in ${v.bufferingSpells} ${v.bufferingSpells === 1 ? 'spell' : 'spells'}`}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-muted-foreground">
          No viewer watched from the relay.
        </p>
      )}
    </div>
  )
}
