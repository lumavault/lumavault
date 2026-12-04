import * as React from 'react'
import {
  CinemaSourcesService,
  RequestMode,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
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
import { MODE_LABELS } from '#/components/admin/cinema/sources/download-job-labels'
import { rpcErrorMessage } from '#/lib/format'

const MODE_ITEMS = [
  RequestMode.WHEN_READY,
  RequestMode.ASAP,
  RequestMode.WAIT_FOR_QUALITY,
].map((mode) => ({ value: mode, label: MODE_LABELS[mode] }))

interface CheckSourcesPanelProps {
  target: SourceTarget | undefined
  initialMode: RequestMode
}

/** Asks every enabled source about the title now, judged by the rules of a picked mode. */
export function CheckSourcesPanel({
  target,
  initialMode,
}: CheckSourcesPanelProps) {
  const [mode, setMode] = React.useState(
    initialMode === RequestMode.UNSPECIFIED
      ? RequestMode.WHEN_READY
      : initialMode,
  )
  const [checkedMode, setCheckedMode] = React.useState<RequestMode | null>(null)
  const query = useQuery(
    CinemaSourcesService.method.listCandidates,
    { target, mode: checkedMode ?? mode },
    { enabled: checkedMode !== null && target !== undefined },
  )

  function check() {
    if (checkedMode === mode) {
      void query.refetch()
    }
    setCheckedMode(mode)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={MODE_ITEMS}
          value={mode}
          onValueChange={(value) => {
            if (value !== null) setMode(value)
          }}
        >
          <SelectTrigger aria-label="Ranking mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {MODE_ITEMS.map((item) => (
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
          disabled={target === undefined}
          onClick={check}
        >
          Check sources
        </LoadingButton>
      </div>
      {checkedMode === null ? null : query.error ? (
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
