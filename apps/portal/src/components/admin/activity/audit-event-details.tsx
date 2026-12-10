import type { JsonObject, JsonValue } from '@bufbuild/protobuf'
import type { AuditEvent } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@lumavault/ui/components/ui/table'
import { cn } from '@lumavault/ui/lib/utils'
import { AUDIT_ACTION_LABELS } from '#/components/admin/activity/audit-action-labels'
import { formatDateTime } from '#/lib/format'

interface FieldChange {
  field: string
  before: JsonValue | undefined
  after: JsonValue | undefined
  changed: boolean
}

/** Every field in before or after, in first-seen order, marking those whose value differs. */
function fieldChanges(
  before: JsonObject | undefined,
  after: JsonObject | undefined,
): FieldChange[] {
  const fields = [
    ...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]),
  ]
  return fields.map((field) => {
    const b = before?.[field]
    const a = after?.[field]
    return {
      field,
      before: b,
      after: a,
      changed: JSON.stringify(b) !== JSON.stringify(a),
    }
  })
}

/** storageCapBytes reads as "Storage cap bytes". */
function fieldLabel(field: string): string {
  const words = field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function formatValue(value: JsonValue | undefined): string {
  if (value === undefined || value === null || value === '') return '—'
  if (Array.isArray(value)) return value.map(formatValue).join(', ')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function Detail({ label, value }: { label: string; value: string }) {
  if (!value) return null
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm break-all">{value}</dd>
    </div>
  )
}

export function AuditEventDetails({ event }: { event: AuditEvent }) {
  const changes = fieldChanges(event.before, event.after)
  return (
    <Card>
      <CardHeader>
        <CardTitle>{AUDIT_ACTION_LABELS[event.action]}</CardTitle>
        <CardDescription>{formatDateTime(event.createdAt)}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {changes.length > 0 ? (
          <Table aria-label="Changed values">
            <TableHeader>
              <TableRow>
                <TableHead>Field</TableHead>
                <TableHead>Before</TableHead>
                <TableHead>After</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {changes.map((c) => (
                <TableRow
                  key={c.field}
                  data-changed={c.changed || undefined}
                  className={cn(c.changed && 'bg-muted/50 font-medium')}
                >
                  <TableCell>{fieldLabel(c.field)}</TableCell>
                  <TableCell className="whitespace-normal break-all">
                    {formatValue(c.before)}
                  </TableCell>
                  <TableCell className="whitespace-normal break-all">
                    {formatValue(c.after)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">
            No values recorded for this action.
          </p>
        )}
        <dl className="flex flex-col gap-3">
          <Detail label="Actor" value={event.actorEmail || 'Server'} />
          <Detail label="Household" value={event.householdName} />
          <Detail
            label="Target"
            value={
              event.targetType ? `${event.targetType} ${event.targetId}` : ''
            }
          />
          <Detail label="IP address" value={event.ip} />
          <Detail label="User agent" value={event.userAgent} />
          <Detail label="Request ID" value={event.requestId} />
        </dl>
      </CardContent>
    </Card>
  )
}
