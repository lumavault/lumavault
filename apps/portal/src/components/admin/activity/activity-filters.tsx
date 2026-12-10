import { Input } from '@lumavault/ui/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import { useDebouncedSearch } from '@lumavault/ui/hooks/use-debounced-search'
import { AUDIT_ACTION_OPTIONS } from '#/components/admin/activity/audit-action-labels'

/** The select value meaning no filter. */
export const ANY = 'any'

/** A time range as datetime-local input values. Empty means unbounded. */
export interface TimeRange {
  since: string
  until: string
}

export interface AuditFilterValues extends TimeRange {
  actorEmail: string
  householdId: string
  /** An AuditAction number as text, or ANY. */
  action: string
}

export interface WorkerRunFilterValues extends TimeRange {
  workerId: string
  /** A WorkerRunStatus number as text, or ANY. */
  status: string
}

interface Option {
  value: string
  label: string
}

function FilterSelect({
  label,
  anyLabel,
  options,
  value,
  onChange,
}: {
  label: string
  anyLabel: string
  options: readonly Option[]
  value: string
  onChange: (value: string) => void
}) {
  const items: Record<string, string> = { [ANY]: anyLabel }
  for (const o of options) items[o.value] = o.label
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(v) => {
        if (v !== null) onChange(v)
      }}
    >
      <SelectTrigger aria-label={label} className="w-52">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {Object.entries(items).map(([v, l]) => (
            <SelectItem key={v} value={v}>
              {l}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function TimeRangeInputs<T extends TimeRange>({
  value,
  onChange,
}: {
  value: T
  onChange: (value: T) => void
}) {
  return (
    <>
      <Input
        type="datetime-local"
        aria-label="From"
        value={value.since}
        onChange={(e) => onChange({ ...value, since: e.target.value })}
        className="w-auto"
      />
      <Input
        type="datetime-local"
        aria-label="Until"
        value={value.until}
        onChange={(e) => onChange({ ...value, until: e.target.value })}
        className="w-auto"
      />
    </>
  )
}

export function AuditFilters({
  value,
  onChange,
  households,
}: {
  value: AuditFilterValues
  onChange: (value: AuditFilterValues) => void
  households: readonly Option[]
}) {
  const search = useDebouncedSearch(value.actorEmail, (actorEmail) =>
    onChange({ ...value, actorEmail }),
  )
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        type="search"
        value={search.draft}
        onChange={(e) => search.setDraft(e.target.value)}
        placeholder="Actor email"
        aria-label="Filter by actor email"
        className="max-w-60"
      />
      <FilterSelect
        label="Filter by household"
        anyLabel="All households"
        options={households}
        value={value.householdId}
        onChange={(householdId) => onChange({ ...value, householdId })}
      />
      <FilterSelect
        label="Filter by action"
        anyLabel="All actions"
        options={AUDIT_ACTION_OPTIONS.map((o) => ({
          value: String(o.value),
          label: o.label,
        }))}
        value={value.action}
        onChange={(action) => onChange({ ...value, action })}
      />
      <TimeRangeInputs value={value} onChange={onChange} />
    </div>
  )
}

export function WorkerRunFilters({
  value,
  onChange,
  workers,
  statuses,
}: {
  value: WorkerRunFilterValues
  onChange: (value: WorkerRunFilterValues) => void
  workers: readonly Option[]
  statuses: readonly Option[]
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSelect
        label="Filter by worker"
        anyLabel="All workers"
        options={workers}
        value={value.workerId}
        onChange={(workerId) => onChange({ ...value, workerId })}
      />
      <FilterSelect
        label="Filter by status"
        anyLabel="Any status"
        options={statuses}
        value={value.status}
        onChange={(status) => onChange({ ...value, status })}
      />
      <TimeRangeInputs value={value} onChange={onChange} />
    </div>
  )
}
