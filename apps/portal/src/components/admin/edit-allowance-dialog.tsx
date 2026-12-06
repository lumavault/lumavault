import * as React from 'react'
import type {
  App,
  HouseholdSummary,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Button } from '@lumavault/ui/components/ui/button'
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
import { useAppForm } from '@lumavault/ui/form'
import {
  capBytesToDraft,
  parseMemberLimit,
  parseStorageCapDraft,
  sameApps,
} from '#/lib/storage-cap'
import { SlidersHorizontalIcon, Undo2Icon } from 'lucide-react'
import { z } from 'zod'

import {
  AllowanceFields,
  allowanceSchema,
  type AllowanceFormValues,
  type AllowanceUsage,
} from './allowance-fields'
import { DialogIconTitle } from './dialog-icon-title'
import { HouseholdUsageMeter } from './household-usage-meter'

const DEFAULT_MEMBER_LIMIT = 4

const editAllowanceSchema = z.object({
  allowance: allowanceSchema,
})

const CHANGE_LABELS: Record<string, string> = {
  storage_cap_bytes: 'storage cap',
  enabled_apps: 'apps',
  member_limit: 'member limit',
}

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

function buildInitialAllowance(
  household: HouseholdSummary | null,
): AllowanceFormValues {
  const allowance = household?.household?.allowance
  return {
    capDraft: capBytesToDraft(allowance?.storageCapBytes ?? 0n),
    enabledApps: [...(allowance?.enabledApps ?? [])],
    memberLimit: String(allowance?.memberLimit ?? DEFAULT_MEMBER_LIMIT),
  }
}

function describeChanges(changedPaths: readonly string[]): string {
  if (changedPaths.length === 0) return 'No changes yet'
  const labels = changedPaths.map((path) => CHANGE_LABELS[path] ?? path)
  const count = `${changedPaths.length} ${changedPaths.length === 1 ? 'change' : 'changes'}`
  return `${count}: ${labels.join(', ')}`
}

export function EditAllowanceDialog({
  household,
  isPending,
  error,
  onClose,
  onSave,
}: EditAllowanceDialogProps) {
  const originalAllowance = household?.household?.allowance
  const originalCapBytes = originalAllowance?.storageCapBytes ?? 0n
  const originalCapDraft = capBytesToDraft(originalCapBytes)
  const originalApps = originalAllowance?.enabledApps ?? []
  const originalLimit = originalAllowance?.memberLimit ?? DEFAULT_MEMBER_LIMIT

  const usage = React.useMemo<AllowanceUsage | undefined>(
    () =>
      household
        ? {
            usedBytes: household.usage?.usedBytes ?? 0n,
            memberCount: household.memberCount,
            pendingInviteCount: household.pendingInviteCount,
          }
        : undefined,
    [household],
  )

  function computeChanges(values: AllowanceFormValues) {
    const capEdited =
      values.capDraft.unlimited !== originalCapDraft.unlimited ||
      values.capDraft.amount !== originalCapDraft.amount ||
      values.capDraft.unit !== originalCapDraft.unit
    const parsedCapBytes = capEdited
      ? parseStorageCapDraft(values.capDraft)
      : originalCapBytes
    const capChanged =
      capEdited &&
      parsedCapBytes !== null &&
      parsedCapBytes !== originalCapBytes
    const appsChanged =
      Boolean(household) && !sameApps(values.enabledApps, originalApps)
    const parsedMemberLimit = parseMemberLimit(values.memberLimit)
    const limitChanged =
      Boolean(household) &&
      parsedMemberLimit !== null &&
      parsedMemberLimit !== originalLimit

    const changedPaths: string[] = []
    if (capChanged) changedPaths.push('storage_cap_bytes')
    if (appsChanged) changedPaths.push('enabled_apps')
    if (limitChanged) changedPaths.push('member_limit')

    const isValid =
      (!capEdited || parsedCapBytes !== null) &&
      values.enabledApps.length > 0 &&
      parsedMemberLimit !== null

    return {
      changedPaths,
      parsedCapBytes,
      parsedMemberLimit,
      canSave:
        Boolean(household) && changedPaths.length > 0 && isValid && !isPending,
    }
  }

  const form = useAppForm({
    defaultValues: {
      allowance: buildInitialAllowance(household),
    },
    validators: {
      onChange: editAllowanceSchema,
      onSubmit: editAllowanceSchema,
    },
    onSubmit: async ({ value }) => {
      if (!household?.household) return
      const { canSave, changedPaths, parsedCapBytes, parsedMemberLimit } =
        computeChanges(value.allowance)
      if (!canSave || parsedMemberLimit === null) return

      await onSave({
        householdId: household.household.id,
        householdName: household.household.name,
        storageCapBytes: parsedCapBytes ?? originalCapBytes,
        enabledApps: value.allowance.enabledApps,
        memberLimit: parsedMemberLimit,
        changedPaths,
      })
    },
  })

  React.useEffect(() => {
    if (!household) return
    form.reset({ allowance: buildInitialAllowance(household) })
  }, [form, household])

  const ownerName = household?.owner?.name || household?.owner?.email

  return (
    <Dialog
      open={Boolean(household)}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogIconTitle icon={SlidersHorizontalIcon}>
            <DialogTitle>
              Edit allowance: {household?.household?.name}
            </DialogTitle>
          </DialogIconTitle>
          <DialogDescription>
            {ownerName
              ? `Owned by ${ownerName}. Only the fields you change are sent to the server.`
              : 'Only the fields you change are sent to the server.'}
          </DialogDescription>
        </DialogHeader>

        {household ? (
          <HouseholdUsageMeter
            usedBytes={household.usage?.usedBytes ?? 0n}
            reservedBytes={household.usage?.reservedBytes ?? 0n}
            capBytes={originalCapBytes}
            memberCount={household.memberCount}
            pendingInviteCount={household.pendingInviteCount}
            memberLimit={originalLimit}
          />
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
          noValidate
          className="flex flex-col gap-4"
        >
          <form.AppForm>
            <FieldGroup>
              <AllowanceFields
                form={form}
                fields="allowance"
                disabled={isPending}
                usage={usage}
              />
            </FieldGroup>

            {error ? (
              <StatusAlert variant="destructive" description={error} />
            ) : null}

            <form.Subscribe selector={(state) => state.values.allowance}>
              {(allowance) => {
                const { canSave, changedPaths } = computeChanges(allowance)
                return (
                  <DialogFooter className="sm:items-center">
                    <p
                      aria-live="polite"
                      className="text-xs text-muted-foreground sm:mr-auto"
                    >
                      {describeChanges(changedPaths)}
                    </p>
                    {changedPaths.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() =>
                          form.reset({
                            allowance: buildInitialAllowance(household),
                          })
                        }
                      >
                        <Undo2Icon data-icon="inline-start" />
                        Reset
                      </Button>
                    ) : null}
                    <Button type="button" variant="outline" onClick={onClose}>
                      Cancel
                    </Button>
                    <form.SubmitButton loading={isPending} disabled={!canSave}>
                      Save changes
                    </form.SubmitButton>
                  </DialogFooter>
                )
              }}
            </form.Subscribe>
          </form.AppForm>
        </form>
      </DialogContent>
    </Dialog>
  )
}
