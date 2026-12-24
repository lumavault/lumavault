import type * as React from 'react'
import {
  DownloadStep,
  type DownloadJobEvent,
  type RaceFinishedEvent,
  type TorrentFileChoice,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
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
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { CandidateVerdictsTable } from '#/components/admin/cinema/sources/candidate-verdicts-table'
import {
  offerRefs,
  type OfferRef,
} from '#/components/admin/cinema/sources/download-job-history'
import {
  COPY_KIND_LABELS,
  FILE_CHOICE_LABELS,
  MODE_LABELS,
  offerLabel,
  PRIORITY_LABELS,
  STEP_LABELS,
} from '#/components/admin/cinema/sources/download-job-labels'
import { formatDateTime, formatDurationMs } from '#/lib/format'
import { ChevronRightIcon } from 'lucide-react'

function who(event: DownloadJobEvent): string {
  return event.userName || (event.userId ? 'a deleted account' : 'someone')
}

function RaceTable({
  race,
  refs,
}: {
  race: RaceFinishedEvent
  refs: Map<number, OfferRef>
}) {
  return (
    <Table aria-label="Racers">
      <TableHeader>
        <TableRow>
          <TableHead>Offer</TableHead>
          <TableHead className="text-right">Downloaded</TableHead>
          <TableHead className="text-right">First data</TableHead>
          <TableHead className="text-right">Speed</TableHead>
          <TableHead>Ended early</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {race.racers.map((r) => (
          <TableRow key={r.candidateIndex}>
            <TableCell>
              {offerLabel(refs.get(r.candidateIndex))}
              {r.candidateIndex === race.winnerIndex ? (
                <Badge className="ml-2">Winner</Badge>
              ) : null}
            </TableCell>
            <TableCell className="text-right lv-num">
              {formatBytes(r.downloadedBytes)}
            </TableCell>
            <TableCell className="text-right lv-num">
              {r.firstByteMs === undefined
                ? '—'
                : formatDurationMs(r.firstByteMs)}
            </TableCell>
            <TableCell className="text-right lv-num">
              {`${formatBytes(r.bytesPerSecond)}/s`}
            </TableCell>
            <TableCell className="whitespace-normal text-destructive">
              {r.error || '—'}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function FileTable({ choice }: { choice: TorrentFileChoice }) {
  return (
    <Table aria-label="Torrent files">
      <TableHeader>
        <TableRow>
          <TableHead>File</TableHead>
          <TableHead className="text-right">Size</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {choice.files.map((f) => (
          <TableRow
            key={f.index}
            data-state={f.index === choice.chosenIndex ? 'selected' : undefined}
          >
            <TableCell className="max-w-80 whitespace-normal break-all">
              {f.path}
              {f.index === choice.chosenIndex ? (
                <Badge className="ml-2">Chosen</Badge>
              ) : null}
            </TableCell>
            <TableCell className="text-right lv-num">
              {formatBytes(f.sizeBytes)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

// Race rows name racers by the index the race used, which is the ranked order then.
function raceRefs(race: RaceFinishedEvent, winner: OfferRef | undefined) {
  const refs = new Map<number, OfferRef>()
  for (const r of race.racers) {
    refs.set(r.candidateIndex, {
      rank:
        r.candidateIndex === race.winnerIndex && winner
          ? winner.rank
          : r.candidateIndex,
      slot: r.candidateIndex,
    })
  }
  return refs
}

/** A one-line summary of the event, and its details when it has any. */
function describe(
  event: DownloadJobEvent,
  ref: OfferRef | undefined,
): { title: string; body?: React.ReactNode } {
  const d = event.details
  const offer = offerLabel(ref)
  switch (d.case) {
    case 'requested':
    case 'joined': {
      const verb = d.case === 'requested' ? 'Requested' : 'Joined'
      return {
        title: `${verb} by ${who(event)} (${MODE_LABELS[d.value.mode]}, ${PRIORITY_LABELS[d.value.priority]} priority)`,
      }
    }
    case 'ranked': {
      const fallback = d.value.fallbackUsed
        ? ', nothing passed the Play now rules so Download rules were used'
        : ''
      return {
        title: `Ranked ${d.value.candidates.length} offers by ${MODE_LABELS[d.value.mode]} rules${fallback}`,
        body: (
          <div className="flex flex-col gap-2">
            {d.value.sourceErrors.map((e) => (
              <p key={e.sourceId} className="text-destructive">
                {e.sourceName} failed: {e.error}
              </p>
            ))}
            <CandidateVerdictsTable
              candidates={d.value.candidates}
              collapsible
            />
          </div>
        ),
      }
    }
    case 'requeued': {
      const { leaseExpirations: n, maxLeaseExpirations: max } = d.value
      const count = `${n} of ${max}`
      return {
        title:
          n >= max
            ? `Lease expired (${count}), giving up on this offer`
            : `Lease expired (${count}), back in the queue`,
      }
    }
    case 'claimed':
      return { title: 'Claimed by the downloader' }
    case 'attemptStarted':
      return { title: `Started ${offer}` }
    case 'stepChanged':
      return { title: `Step: ${STEP_LABELS[d.value.step]}` }
    case 'copyStarted':
      return { title: `Started the ${COPY_KIND_LABELS[d.value.kind]} copy` }
    case 'raceFinished':
      return {
        title: `Race won by ${offerLabel(ref && { rank: ref.rank, slot: ref.rank })}`,
        body: <RaceTable race={d.value} refs={raceRefs(d.value, ref)} />,
      }
    case 'fileChosen': {
      const choice = d.value.choice
      const reason = choice ? FILE_CHOICE_LABELS[choice.reason] : ''
      return {
        title: `Chose a file in ${offer}${reason ? `, ${reason}` : ''}`,
        body: choice ? <FileTable choice={choice} /> : undefined,
      }
    }
    case 'attemptFailed':
      return {
        // The lease sweep fails a candidate with no step, as no downloader reported one.
        title: `${offer[0]!.toUpperCase()}${offer.slice(1)} failed${d.value.step === DownloadStep.UNSPECIFIED ? '' : ` while ${STEP_LABELS[d.value.step].toLowerCase()}`}`,
        body: d.value.error ? (
          <p className="text-destructive">{d.value.error}</p>
        ) : undefined,
      }
    case 'released':
      return { title: 'Released to make room for Play now' }
    case 'servingStarted':
      return { title: 'Relay started serving' }
    case 'stallStarted':
      return { title: 'Stalled waiting for data' }
    case 'stallEnded':
      return { title: 'Stall ended' }
    case 'finished':
      return { title: `Finished with ${offer}, added to the library` }
    case 'storageWait':
      return {
        title: 'Waiting for space to save the file',
        body: d.value.error ? (
          <p className="text-muted-foreground">{d.value.error}</p>
        ) : undefined,
      }
    case 'unavailable':
      return { title: `Unavailable: ${d.value.error || 'no reason given'}` }
    case 'cancelled':
      return {
        title: d.value.bySuperAdmin
          ? `Cancelled by ${who(event)}`
          : `Cancelled after ${who(event)} withdrew the last request`,
      }
    case 'firstFrame':
      return {
        title: `${who(event)} saw the first frame after ${formatDurationMs(d.value.firstFrameMs)}`,
      }
    case 'buffering': {
      const spell = d.value.spell
      const after = spell?.afterSeek ? ' after a seek' : ''
      return {
        title: `${who(event)} buffered ${formatDurationMs(spell?.durationMs ?? 0)} at ${formatPosition(spell?.positionSeconds ?? 0)}${after}`,
      }
    }
    default:
      return { title: 'Unknown event' }
  }
}

function formatPosition(seconds: number): string {
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** Everything recorded about a job, oldest first. An event's details stay folded until asked for. */
export function DownloadJobTimeline({
  events,
}: {
  events: DownloadJobEvent[]
}) {
  if (events.length === 0) {
    return <p className="text-muted-foreground">Nothing recorded yet.</p>
  }
  const refs = offerRefs(events)
  return (
    <ol aria-label="Timeline" className="flex flex-col gap-2 border-l pl-4">
      {events.map((event) => {
        const { title, body } = describe(event, refs.get(event.id))
        const time = (
          <time className="text-muted-foreground lv-num">
            {formatDateTime(event.occurredAt)}
          </time>
        )
        return (
          <li key={event.id}>
            {body ? (
              <Collapsible className="flex flex-col gap-1">
                <CollapsibleTrigger className="group/event flex flex-wrap items-baseline gap-x-2 text-left outline-none hover:underline focus-visible:underline">
                  {time}
                  <span className="font-medium">{title}</span>
                  <ChevronRightIcon className="size-3.5 self-center text-muted-foreground transition-transform group-data-[panel-open]/event:rotate-90" />
                </CollapsibleTrigger>
                <CollapsibleContent>{body}</CollapsibleContent>
              </Collapsible>
            ) : (
              <div className="flex flex-wrap items-baseline gap-x-2">
                {time}
                <span className="font-medium">{title}</span>
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
