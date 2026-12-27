import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@lumavault/ui/components/ui/collapsible'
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
import { ChevronRightIcon } from 'lucide-react'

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

// An offer's wall time, with its steps folded away until asked for.
function OfferTimingRows({ offer }: { offer: OfferTimings }) {
  const title = offerTitle(offer)
  if (offer.steps.length === 0) {
    return (
      <dl aria-label={title}>
        <Row label={title} value={spanText(offer.span)} />
      </dl>
    )
  }
  return (
    <Collapsible>
      <CollapsibleTrigger className="group/offer flex w-full items-center justify-between gap-4 py-1 text-left font-medium outline-none hover:underline focus-visible:underline">
        <span className="flex items-center gap-1">
          <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-data-[panel-open]/offer:rotate-90" />
          {title}
        </span>
        <span className="lv-num">{spanText(offer.span)}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <dl aria-label={title} className="divide-y border-t">
          {offer.steps.map((row) => (
            <Row key={row.step} sub {...stepRow(row)} />
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * How long the job took since its request, how much of that was idle, each offer's wall time
 * with its steps behind a fold, how soon the title could be watched, and what viewers waited.
 */
export function DownloadJobTimings({ timings }: { timings: JobTimings }) {
  return (
    <div className="flex flex-col gap-2">
      <dl aria-label="Job timings" className="divide-y">
        <Row label="Total since request" value={spanText(timings.total)} />
        <Row label="Idle" value={spanText(timings.idle)} />
        <Row
          label={
            timings.servesFromLibrary ? 'Time to library' : 'Time to serve'
          }
          value={spanText(timings.toServe)}
        />
        <Row label="Waiting in line" value={spanText(timings.waitingInLine)} />
      </dl>
      {timings.offers.length > 0 ? (
        <div className="divide-y border-y">
          {timings.offers.map((offer, i) => (
            <OfferTimingRows key={i} offer={offer} />
          ))}
        </div>
      ) : null}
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
