import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumavault/ui/components/ui/table'
import type {
  JobTimings,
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

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  )
}

/** How long each step took, how soon the title could be watched, and what viewers waited. */
export function DownloadJobTimings({ timings }: { timings: JobTimings }) {
  return (
    <div className="flex flex-col gap-3">
      <dl aria-label="Job timings" className="divide-y">
        <Row label="Waiting in line" value={spanText(timings.queued)} />
        {timings.steps.map(({ step, span }) => (
          <Row key={step} label={STEP_LABELS[step]} value={spanText(span)} />
        ))}
        <Row
          label={
            timings.servesFromLibrary ? 'Time to library' : 'Time to serve'
          }
          value={spanText(timings.toServe)}
        />
      </dl>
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
                <TableCell className="text-right tabular-nums">
                  {msText(v.firstFrameMs)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {msText(v.timeToPlayMs)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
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
