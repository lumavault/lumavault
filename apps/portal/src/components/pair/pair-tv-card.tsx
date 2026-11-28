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
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldDescription, FieldGroup } from '@lumavault/ui/components/ui/field'
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from '@lumavault/ui/components/ui/input-otp'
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
  onSubmit: (code: string) => void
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
  const [code, setCode] = React.useState(() =>
    normalizePairingCode(initialCode),
  )

  React.useEffect(() => {
    if (approvedDevice) {
      setCode('')
    }
  }, [approvedDevice])

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    onSubmit(code)
  }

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
          <form onSubmit={handleSubmit} noValidate>
            <FieldGroup>
              {error ? (
                <StatusAlert variant="destructive" description={error} />
              ) : null}

              <FormField id="pairing-code" label="Pairing code">
                <div className="flex justify-center py-2">
                  <InputOTP
                    id="pairing-code"
                    maxLength={PAIRING_CODE_LENGTH}
                    value={code}
                    onChange={(value) => {
                      onCodeChange()
                      setCode(normalizePairingCode(value))
                    }}
                    pasteTransformer={normalizePairingCode}
                    disabled={isSubmitting}
                  >
                    {[0, 3].map((start) => (
                      <React.Fragment key={start}>
                        {start > 0 ? <InputOTPSeparator /> : null}
                        <InputOTPGroup>
                          {[start, start + 1, start + 2].map((index) => (
                            <InputOTPSlot
                              key={index}
                              index={index}
                              className="size-10 font-mono text-base"
                            />
                          ))}
                        </InputOTPGroup>
                      </React.Fragment>
                    ))}
                  </InputOTP>
                </div>
                <FieldDescription>
                  Spaces, dashes, and lowercase letters are handled
                  automatically.
                </FieldDescription>
              </FormField>

              <LoadingButton
                type="submit"
                loading={isSubmitting}
                disabled={code.length !== PAIRING_CODE_LENGTH}
                className="w-full"
              >
                Approve Apple TV
              </LoadingButton>
            </FieldGroup>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
