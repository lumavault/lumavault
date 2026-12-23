import * as React from 'react'
import { Button, buttonVariants } from '@lumavault/ui/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { ShortcutKeys } from '@lumavault/ui/components/ui/custom/shortcut-keys'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from '@lumavault/ui/components/ui/input-otp'
import { useAppForm } from '@lumavault/ui/form'
import { cn } from '@lumavault/ui/lib/utils'
import { useShortcutAction } from '@lumavault/ui/shortcuts'
import {
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ClipboardPasteIcon,
  RectangleEllipsisIcon,
  TvIcon,
} from 'lucide-react'
import { toast } from 'sonner'

import {
  CODE_GROUP_SIZE,
  CODE_GROUP_STARTS,
  PAIRING_CODE_LENGTH,
  type AppReturnTarget,
} from './constants'
import { normalizePairingCode } from './pairing'

export interface PairTvCardProps {
  householdName: string | null
  initialCode?: string
  returnTarget?: AppReturnTarget | null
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
  returnTarget = null,
  approvedDevice,
  isSubmitting,
  error,
  onSubmit,
  onCodeChange,
  onReset,
}: PairTvCardProps) {
  const codeRef = React.useRef<HTMLInputElement>(null)
  const form = useAppForm({
    defaultValues: {
      code: normalizePairingCode(initialCode),
    },
    onSubmit: async ({ value }) => {
      await onSubmit(value.code)
    },
  })

  // The clipboard API exists only on https and localhost, so plain http LAN hosts rely on native paste.
  const canReadClipboard = typeof navigator.clipboard?.readText === 'function'

  async function pasteCode() {
    // Resetting the mutation mid-approval would drop its success handler.
    if (isSubmitting) return
    let text: string
    try {
      text = await navigator.clipboard.readText()
    } catch {
      toast.error('Could not read the clipboard.')
      return
    }
    const code = normalizePairingCode(text)
    if (!code) {
      toast.error('No pairing code found on the clipboard.')
      return
    }
    onCodeChange()
    form.setFieldValue('code', code)
    codeRef.current?.focus()
  }

  useShortcutAction(
    !approvedDevice && {
      id: 'pair.enter-code',
      label: 'Enter pairing code',
      group: 'Actions',
      keys: 'c',
      icon: RectangleEllipsisIcon,
      keywords: ['pair', 'tv', 'code', 'device'],
      enabled: !isSubmitting,
      run: () => codeRef.current?.focus(),
    },
  )
  useShortcutAction(
    !approvedDevice &&
      canReadClipboard && {
        id: 'pair.paste-code',
        label: 'Paste pairing code',
        group: 'Actions',
        icon: ClipboardPasteIcon,
        keywords: ['pair', 'tv', 'clipboard'],
        enabled: !isSubmitting,
        run: () => void pasteCode(),
      },
  )
  useShortcutAction(
    Boolean(approvedDevice) &&
      !returnTarget && {
        id: 'pair.another',
        label: 'Pair another Apple TV',
        group: 'Actions',
        icon: TvIcon,
        keywords: ['pair', 'tv', 'again'],
        run: onReset,
      },
  )

  React.useEffect(() => {
    if (approvedDevice) {
      form.reset({ code: '' })
    }
  }, [approvedDevice, form])

  const cardTitle = returnTarget
    ? `Approve ${returnTarget.label}`
    : 'Approve TV sign-in'
  const cardDescription = householdName
    ? `Household: ${householdName}`
    : 'Server Super-Admin'
  const approvedTitle = returnTarget ? 'Device signed in' : 'TV signed in'
  const approvedDescription = householdName
    ? `${approvedDevice} is now signed in to ${householdName}.`
    : `${approvedDevice} is now signed in.`
  const submitLabel = returnTarget
    ? `Approve ${returnTarget.label}`
    : 'Approve Apple TV'

  return (
    <Card>
      <CardHeader>
        <CardTitle>{cardTitle}</CardTitle>
        <CardDescription>{cardDescription}</CardDescription>
        {!approvedDevice ? (
          <CardAction
            aria-hidden="true"
            className="hidden items-center gap-1.5 text-[0.625rem] text-muted-foreground sm:flex"
          >
            Code
            <ShortcutKeys keys="c" />
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {approvedDevice ? (
          <div className="flex flex-col gap-4">
            <StatusAlert
              variant="success"
              icon={<CheckCircle2Icon />}
              title={approvedTitle}
              description={approvedDescription}
              className="duration-300 animate-in fade-in-0 zoom-in-95 motion-reduce:animate-none"
            />
            {returnTarget ? (
              <a href={returnTarget.url} className={buttonVariants()}>
                Return to {returnTarget.label}
                <ArrowUpRightIcon data-icon="inline-end" />
              </a>
            ) : (
              <Button type="button" variant="outline" onClick={onReset}>
                Pair another Apple TV
              </Button>
            )}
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
                    const complete =
                      field.state.value.length === PAIRING_CODE_LENGTH
                    return (
                      <FormField
                        id={inputId}
                        label="Pairing code"
                        disabled={isSubmitting}
                      >
                        <div className="flex flex-col items-center gap-3 py-2">
                          <InputOTP
                            ref={codeRef}
                            id={inputId}
                            name={field.name}
                            maxLength={PAIRING_CODE_LENGTH}
                            // Codes mix letters and digits, so phones need the full keyboard, not the default number pad.
                            inputMode="text"
                            autoCapitalize="characters"
                            autoCorrect="off"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(value) => {
                              onCodeChange()
                              field.handleChange(normalizePairingCode(value))
                            }}
                            pasteTransformer={normalizePairingCode}
                            disabled={isSubmitting}
                            aria-keyshortcuts="C"
                            containerClassName="gap-2"
                          >
                            {CODE_GROUP_STARTS.map((start) => (
                              <React.Fragment key={start}>
                                {start > 0 ? <InputOTPSeparator /> : null}
                                <InputOTPGroup
                                  className={cn(
                                    'transition-shadow duration-300',
                                    complete &&
                                      !error &&
                                      'shadow-[0_0_0_4px_var(--glow)]',
                                  )}
                                >
                                  {Array.from(
                                    { length: CODE_GROUP_SIZE },
                                    (_, offset) => start + offset,
                                  ).map((index) => (
                                    <InputOTPSlot
                                      key={index}
                                      index={index}
                                      aria-invalid={error ? true : undefined}
                                      className={cn(
                                        'size-11 font-mono text-xl font-semibold sm:size-12',
                                        complete &&
                                          !error &&
                                          'border-ring/70 bg-ring/5',
                                      )}
                                    />
                                  ))}
                                </InputOTPGroup>
                              </React.Fragment>
                            ))}
                          </InputOTP>
                          {canReadClipboard ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="text-muted-foreground"
                              disabled={isSubmitting}
                              onClick={() => void pasteCode()}
                            >
                              <ClipboardPasteIcon data-icon="inline-start" />
                              Paste code
                            </Button>
                          ) : null}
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
                      {submitLabel}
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
