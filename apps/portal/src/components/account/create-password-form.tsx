import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { resetPasswordSchema } from '@lumavault/ui/auth'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { useMutation as useRpcMutation } from '@lumavault/ui/rpc'
import { rpcErrorMessage } from '#/lib/format'
import { LockKeyholeIcon } from 'lucide-react'

export interface CreatePasswordFormProps {
  onSuccess: () => Promise<void> | void
}

export function CreatePasswordForm({ onSuccess }: CreatePasswordFormProps) {
  const setPasswordMutation = useRpcMutation(IamService.method.setPassword)

  const form = useAppForm({
    defaultValues: {
      newPassword: '',
      confirmPassword: '',
    },
    validators: {
      onSubmit: resetPasswordSchema,
    },
    onSubmitInvalid: () => {
      setPasswordMutation.reset()
    },
    onSubmit: async ({ value }) => {
      try {
        await setPasswordMutation.mutateAsync({
          newPassword: value.newPassword,
        })
        form.reset()
        await onSuccess()
      } catch {
        // Error state is rendered from setPasswordMutation.error.
      }
    },
  })

  const isCreating = setPasswordMutation.isPending

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      {setPasswordMutation.error ? (
        <StatusAlert
          variant="destructive"
          description={rpcErrorMessage(
            setPasswordMutation.error,
            'Could not create password.',
          )}
        />
      ) : null}

      <form.AppForm>
        <FieldGroup>
          <form.AppField name="newPassword">
            {(field) => (
              <field.PasswordField
                label="New password"
                autoComplete="new-password"
                icon={LockKeyholeIcon}
                showStrength
                disabled={isCreating}
              />
            )}
          </form.AppField>

          <form.AppField name="confirmPassword">
            {(field) => (
              <field.ConfirmPasswordField
                matchField="newPassword"
                label="Confirm new password"
                autoComplete="new-password"
                icon={LockKeyholeIcon}
                disabled={isCreating}
              />
            )}
          </form.AppField>

          <div>
            <form.SubmitButton loading={isCreating}>
              Create password
            </form.SubmitButton>
          </div>
        </FieldGroup>
      </form.AppForm>
    </form>
  )
}
