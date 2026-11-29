import * as React from 'react'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from '@lumavault/ui/components/ui/input-otp'
import { useAppForm } from '@lumavault/ui/form'
import { CheckCircle2Icon } from 'lucide-react'

export const PAIRING_CODE_LENGTH = 6

export function normalizePairingCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, PAIRING_CODE_LENGTH)
}

export interface PairTvCardProps {
  householdName: string
  initialCode?: string
  approvedDevice: string | null
  isSubmitting: boolean
  error: string | null
  onSubmit: (code: string) => Promise<void> | void
  onCodeChange: () => void
  onReset: () => void
}

export function PairTvCard({
  householdName,
  initialCode = '',
  approvedDevice,
  isSubmitting,
  error,
  onSubmit,
  onCodeChange,
  onReset,
}: PairTvCardProps) {
  const form = useAppForm({
    defaultValues: {
      code: normalizePairingCode(initialCode),
    },
    onSubmit: async ({ value }) => {
      await onSubmit(value.code)
    },
  })

  React.useEffect(() => {
    if (approvedDevice) {
      form.reset({ code: '' })
    }
  }, [approvedDevice, form])

  return (
    <Card>
      <CardHeader>
        <CardTitle>Approve TV sign-in</CardTitle>
        <CardDescription>Household: {householdName}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {approvedDevice ? (
          <div className="flex flex-col gap-4">
            <StatusAlert
              icon={<CheckCircle2Icon />}
              title="TV signed in"
              description={`${approvedDevice} is now signed in to ${householdName}.`}
            />
            <Button type="button" variant="outline" onClick={onReset}>
              Pair another Apple TV
            </Button>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void form.handleSubmit()
            }}
            noValidate
          >
            <form.AppForm>
              <FieldGroup>
                {error ? (
                  <StatusAlert variant="destructive" description={error} />
                ) : null}

                <form.Field name="code">
                  {(field) => {
                    const inputId = `${field.form.formId}-${field.name}`
                    return (
                      <FormField
                        id={inputId}
                        label="Pairing code"
                        description="Spaces, dashes, and lowercase letters are handled automatically."
                        disabled={isSubmitting}
                      >
                        <div className="flex justify-center py-2">
                          <InputOTP
                            id={inputId}
                            name={field.name}
                            maxLength={PAIRING_CODE_LENGTH}
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(value) => {
                              onCodeChange()
                              field.handleChange(normalizePairingCode(value))
                            }}
                            pasteTransformer={normalizePairingCode}
                            disabled={isSubmitting}
                          >
                            {[0, 3].map((start) => (
                              <React.Fragment key={start}>
                                {start > 0 ? <InputOTPSeparator /> : null}
                                <InputOTPGroup>
                                  {[start, start + 1, start + 2].map(
                                    (index) => (
                                      <InputOTPSlot
                                        key={index}
                                        index={index}
                                        className="size-10 font-mono text-base"
                                      />
                                    ),
                                  )}
                                </InputOTPGroup>
                              </React.Fragment>
                            ))}
                          </InputOTP>
                        </div>
                      </FormField>
                    )
                  }}
                </form.Field>

                <form.Subscribe
                  selector={(state) =>
                    state.values.code.length !== PAIRING_CODE_LENGTH
                  }
                >
                  {(incomplete) => (
                    <form.SubmitButton
                      loading={isSubmitting}
                      disabled={incomplete}
                      className="w-full"
                    >
                      Approve Apple TV
                    </form.SubmitButton>
                  )}
                </form.Subscribe>
              </FieldGroup>
            </form.AppForm>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
