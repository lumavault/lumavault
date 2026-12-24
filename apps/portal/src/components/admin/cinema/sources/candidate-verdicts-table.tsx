import * as React from 'react'
import {
  CandidateOutcome,
  SourceTransport,
  type RankedCandidate,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumavault/ui/components/ui/table'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import {
  BELOW_SIZE_FLOOR_LABEL,
  verdictLabel,
} from '#/components/admin/cinema/sources/download-job-labels'

function isKept(c: RankedCandidate): boolean {
  const outcome = c.verdict?.outcome
  return (
    outcome === CandidateOutcome.KEPT ||
    outcome === CandidateOutcome.KEPT_BY_FALLBACK
  )
}

interface CandidateVerdictsTableProps {
  candidates: RankedCandidate[]
  /** Shows only kept offers until the Super-Admin asks for all of them. */
  collapsible?: boolean
}

/** Every offered stream with what ranking did with it. */
export function CandidateVerdictsTable({
  candidates,
  collapsible = false,
}: CandidateVerdictsTableProps) {
  const [expanded, setExpanded] = React.useState(false)
  const kept = candidates.filter(isKept)
  const canCollapse = collapsible && kept.length < candidates.length
  const shown = canCollapse && !expanded ? kept : candidates

  return (
    <div className="flex flex-col gap-2">
      {shown.length > 0 ? (
        <Table aria-label="Offered streams">
          <TableHeader>
            <TableRow>
              <TableHead>Verdict</TableHead>
              <TableHead>Stream</TableHead>
              <TableHead className="text-right">Height</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead className="text-right">Seeders</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((c, i) => (
              <TableRow key={i}>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <Badge variant={isKept(c) ? 'default' : 'outline'}>
                      {verdictLabel(c.verdict)}
                    </Badge>
                    {c.verdict?.belowSizeFloor ? (
                      <span className="text-muted-foreground">
                        {BELOW_SIZE_FLOOR_LABEL}
                      </span>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="max-w-72 whitespace-normal">
                  <div className="flex flex-col">
                    <span>
                      {c.candidate?.sourceName}
                      {c.candidate?.transport === SourceTransport.HTTPS
                        ? ' · direct link'
                        : ''}
                    </span>
                    <span className="text-muted-foreground break-words">
                      {c.candidate?.streamTitle}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="text-right lv-num">
                  {c.candidate?.resolutionHeight
                    ? `${c.candidate.resolutionHeight}p`
                    : '—'}
                </TableCell>
                <TableCell className="text-right lv-num">
                  {c.candidate?.sizeBytes === undefined
                    ? '—'
                    : formatBytes(c.candidate.sizeBytes)}
                </TableCell>
                <TableCell className="text-right lv-num">
                  {c.candidate?.seeders ?? '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-muted-foreground">No offer was kept.</p>
      )}
      {canCollapse ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="self-start px-0"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded
            ? 'Show kept offers only'
            : `Show all ${candidates.length} offers`}
        </Button>
      ) : null}
    </div>
  )
}
