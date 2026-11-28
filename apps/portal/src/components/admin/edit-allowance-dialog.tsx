import * as React from 'react'
import type {
  App,
  HouseholdSummary,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import {
  capBytesToDraft,
  parseMemberLimit,
  parseStorageCapDraft,
  sameApps,
  type StorageCapDraft,
} from '#/lib/storage-cap'

import { AllowanceFields } from './allowance-fields'

const DEFAULT_MEMBER_LIMIT = 4

export interface AllowanceUpdatePayload {
  householdId: string
  householdName: string
  storageCapBytes: bigint
  enabledApps: App[]
  memberLimit: number
  changedPaths: string[]
}

export interface EditAllowanceDialogProps {
  household: HouseholdSummary | null
  isPending: boolean
  error: string | null
  onClose: () => void
  onSave: (payload: AllowanceUpdatePayload) => Promise<void> | void
}

export function EditAllowanceDialog({
  household,
  isPending,
  error,
  onClose,
  onSave,
}: EditAllowanceDialogProps) {
  const [capDraft, setCapDraft] = React.useState<StorageCapDraft>(() =>
    capBytesToDraft(0n),
  )
  const [capTouched, setCapTouched] = React.useState(false)
  const [enabledApps, setEnabledApps] = React.useState<App[]>([])
  const [memberLimit, setMemberLimit] = React.useState('')

  React.useEffect(() => {
    if (!household) return
    const allowance = household.household?.allowance
    setCapDraft(capBytesToDraft(allowance?.storageCapBytes ?? 0n))
    setCapTouched(false)
    setEnabledApps([...(allowance?.enabledApps ?? [])])
    setMemberLimit(String(allowance?.memberLimit ?? DEFAULT_MEMBER_LIMIT))
  }, [household])

  const originalAllowance = household?.household?.allowance
  const originalCapBytes = originalAllowance?.storageCapBytes ?? 0n
  const originalApps = originalAllowance?.enabledApps ?? []
  const originalLimit = originalAllowance?.memberLimit ?? DEFAULT_MEMBER_LIMIT

  const parsedCapBytes = capTouched
    ? parseStorageCapDraft(capDraft)
    : originalCapBytes
  const capChanged =
    capTouched && parsedCapBytes !== null && parsedCapBytes !== originalCapBytes
  const appsChanged = Boolean(household) && !sameApps(enabledApps, originalApps)
  const parsedMemberLimit = parseMemberLimit(memberLimit)
  const limitChanged =
    Boolean(household) &&
    parsedMemberLimit !== null &&
    parsedMemberLimit !== originalLimit

  const changedPaths: string[] = []
  if (capChanged) changedPaths.push('storage_cap_bytes')
  if (appsChanged) changedPaths.push('enabled_apps')
  if (limitChanged) changedPaths.push('member_limit')

  const capError =
    capTouched && parsedCapBytes === null
      ? 'Enter a whole number greater than 0.'
      : null
  const appsError =
    enabledApps.length === 0 ? 'Select at least one enabled app.' : null
  const memberLimitError =
    parsedMemberLimit === null
      ? 'Enter a whole number between 1 and 2,147,483,647.'
      : null

  const canSave =
    Boolean(household) &&
    changedPaths.length > 0 &&
    !capError &&
    !appsError &&
    !memberLimitError &&
    !isPending

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!household?.household || !canSave || parsedMemberLimit === null) return
    await onSave({
      householdId: household.household.id,
      householdName: household.household.name,
      storageCapBytes: parsedCapBytes ?? originalCapBytes,
      enabledApps,
      memberLimit: parsedMemberLimit,
      changedPaths,
    })
  }

  return (
    <Dialog
      open={Boolean(household)}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Edit allowance: {household?.household?.name}
          </DialogTitle>
          <DialogDescription>
            Only the fields you change are sent to the server.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          noValidate
          className="flex flex-col gap-4"
        >
          {error ? (
            <StatusAlert variant="destructive" description={error} />
          ) : null}

          <FieldGroup>
            <AllowanceFields
              idPrefix="edit"
              capDraft={capDraft}
              onCapChange={(next) => {
                setCapTouched(true)
                setCapDraft(next)
              }}
              capError={capError}
              enabledApps={enabledApps}
              onEnabledAppsChange={setEnabledApps}
              appsError={appsError}
              memberLimit={memberLimit}
              onMemberLimitChange={setMemberLimit}
              memberLimitError={memberLimitError}
            />
          </FieldGroup>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <LoadingButton
              type="submit"
              loading={isPending}
              disabled={!canSave}
            >
              Save changes
            </LoadingButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
