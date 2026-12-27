import * as React from 'react'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import { useQuery } from '@lumavault/ui/rpc'
import { CandidateVerdictsTable } from '#/components/admin/cinema/sources/candidate-verdicts-table'
import {
  RANKING_CLASSES,
  type RankingClass,
} from '#/components/admin/cinema/sources/download-job-labels'
import { rpcErrorMessage } from '#/lib/format'

const CLASS_ITEMS = RANKING_CLASSES.map((c) => ({
  value: c.key,
  label: c.label,
}))

interface CheckSourcesPanelProps {
  jobId: string
  /** The job's own class, which the picker starts on. */
  initialClass: RankingClass
}

/**
 * Asks every enabled source about the job's title now, judged by the rules of a picked class of
 * job and with the job's own audio choice.
 */
export function CheckSourcesPanel({
  jobId,
  initialClass,
}: CheckSourcesPanelProps) {
  const [picked, setPicked] = React.useState(initialClass)
  const [checked, setChecked] = React.useState<RankingClass | null>(null)
  const judged = checked ?? picked
  const query = useQuery(
    CinemaSourcesService.method.listCandidates,
    { jobId, kind: judged.kind, mode: judged.mode },
    // Every check asks the sources again, and only the button does: a cached answer for a class
    // checked a moment ago would pass for a fresh one.
    { enabled: checked !== null, staleTime: 0, refetchOnWindowFocus: false },
  )

  function check() {
    if (checked === picked) {
      void query.refetch()
    }
    setChecked(picked)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={CLASS_ITEMS}
          value={picked.key}
          onValueChange={(value) => {
            const next = RANKING_CLASSES.find((c) => c.key === value)
            if (next) setPicked(next)
          }}
        >
          <SelectTrigger aria-label="Ranking rules" className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {CLASS_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <LoadingButton
          type="button"
          variant="outline"
          size="sm"
          loading={query.isFetching}
          onClick={check}
        >
          Check sources
        </LoadingButton>
      </div>
      {checked === null ? null : query.error ? (
        <StatusAlert
          variant="destructive"
          description={rpcErrorMessage(query.error, 'Could not check sources.')}
        />
      ) : query.data ? (
        query.data.candidates.length === 0 ? (
          <p className="text-muted-foreground">No source offers this title.</p>
        ) : (
          <CandidateVerdictsTable
            candidates={query.data.candidates}
            collapsible
          />
        )
      ) : null}
    </div>
  )
}
