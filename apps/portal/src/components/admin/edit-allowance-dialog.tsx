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
import { z } from 'zod'

import {
  AllowanceFields,
  allowanceSchema,
  type AllowanceFormValues,
} from './allowance-fields'

const DEFAULT_MEMBER_LIMIT = 4

const editAllowanceSchema = z.object({
  allowance: allowanceSchema,
})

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
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
          noValidate
          className="flex flex-col gap-4"
        >
          {error ? (
            <StatusAlert variant="destructive" description={error} />
          ) : null}

          <form.AppForm>
            <FieldGroup>
              <AllowanceFields
                form={form}
                fields="allowance"
                disabled={isPending}
              />
            </FieldGroup>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <form.Subscribe selector={(state) => state.values.allowance}>
                {(allowance) => (
                  <form.SubmitButton
                    loading={isPending}
                    disabled={!computeChanges(allowance).canSave}
                  >
                    Save changes
                  </form.SubmitButton>
                )}
              </form.Subscribe>
            </DialogFooter>
          </form.AppForm>
        </form>
      </DialogContent>
    </Dialog>
  )
}
