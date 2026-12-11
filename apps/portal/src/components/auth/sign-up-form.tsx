import * as React from 'react'
import {
  magicLinkSchema,
  mapAuthError,
  signUpPasswordSchema,
  useAuthClient,
  useAuthConfig,
  useRefreshViewer,
} from '@lumavault/ui/auth'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Separator } from '@lumavault/ui/components/ui/separator'
import { useAppForm } from '@lumavault/ui/form'
import { Link } from '@tanstack/react-router'
import { LockKeyholeIcon, MailIcon, UserRoundIcon } from 'lucide-react'

import { AuthMethodTabs } from './auth-method-tabs'
import { MagicLinkForm } from './magic-link-form'

export interface SignUpFormProps {
  lockedEmail?: string
  callbackPath?: string
  newUserCallbackPath?: string
  errorCallbackPath?: string
  signInReturnTo?: string
  signInLinkLabel?: string
  passwordSubmitLabel?: string
  magicLinkSubmitLabel?: string
  magicLinkSentDescription?: string
  onPasswordSuccess?: () => Promise<void> | void
}

export function SignUpForm({
  lockedEmail,
  callbackPath = '/',
  newUserCallbackPath,
  errorCallbackPath,
  signInReturnTo,
  signInLinkLabel = 'Sign in',
  passwordSubmitLabel = 'Create account and continue',
  magicLinkSubmitLabel = 'Send sign-in link',
  magicLinkSentDescription,
  onPasswordSuccess,
}: SignUpFormProps) {
  const authClient = useAuthClient()
  const authConfig = useAuthConfig()
  const refreshViewer = useRefreshViewer()

  const [authError, setAuthError] = React.useState<string | null>(null)
  const [pendingAction, setPendingAction] = React.useState<
    'password' | 'magic-link' | null
  >(null)
  const [magicLinkSent, setMagicLinkSent] = React.useState(false)

  const isEmailLocked = lockedEmail !== undefined

  const form = useAppForm({
    defaultValues: {
      email: lockedEmail ?? '',
      name: '',
      password: '',
    },
    validators: {
      onSubmit: signUpPasswordSchema,
    },
    onSubmit: async ({ value }) => {
      setAuthError(null)
      setPendingAction('password')
      try {
        const result = await authClient.signUp.email({
          name: value.name.trim(),
          email: value.email,
          password: value.password,
        })
        if (result.error) {
          setAuthError(mapAuthError(result.error))
          return
        }
        await refreshViewer()
        await onPasswordSuccess?.()
      } catch (err) {
        setAuthError(mapAuthError(err))
      } finally {
        setPendingAction(null)
      }
    },
  })

  React.useEffect(() => {
    if (lockedEmail !== undefined) {
      form.setFieldValue('email', lockedEmail)
    }
  }, [form, lockedEmail])

  async function handleMagicLinkSignUp(submittedEmail: string) {
    if (!isEmailLocked) {
      const parsed = magicLinkSchema.safeParse({ email: submittedEmail })
      if (!parsed.success) {
        const message =
          parsed.error.issues[0]?.message ?? 'Enter a valid email.'
        form.setFieldMeta('email', (prev) => ({
          ...prev,
          isTouched: true,
          errorMap: { ...prev.errorMap, onSubmit: message },
        }))
        return
      }
    }

    setAuthError(null)
    setMagicLinkSent(false)
    setPendingAction('magic-link')

    const portalBase = authConfig.portalUrl.replace(/\/+$/, '')
    const callbackURL = `${portalBase}${callbackPath}`
    const errorCallbackURL = `${portalBase}${errorCallbackPath ?? callbackPath}`

    try {
      const result = await authClient.signIn.magicLink({
        email: submittedEmail.trim(),
        name: form.state.values.name.trim() || undefined,
        callbackURL,
        ...(newUserCallbackPath
          ? { newUserCallbackURL: `${portalBase}${newUserCallbackPath}` }
          : {}),
        errorCallbackURL,
      })
      if (result.error) {
        setAuthError(mapAuthError(result.error))
        return
      }
      setMagicLinkSent(true)
    } catch (err) {
      setAuthError(mapAuthError(err))
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <form.AppForm>
      {authError ? (
        <StatusAlert variant="destructive" description={authError} />
      ) : null}

      <FieldGroup>
        <form.AppField name="email">
          {(field) => (
            <field.TextField
              label="Email"
              type="email"
              autoComplete="email"
              icon={MailIcon}
              description={
                isEmailLocked
                  ? 'This invite only works for this address.'
                  : undefined
              }
              disabled={isEmailLocked || pendingAction !== null}
            />
          )}
        </form.AppField>

        <form.AppField name="name">
          {(field) => (
            <field.TextField
              label="Your name"
              autoComplete="name"
              icon={UserRoundIcon}
              autoFocus
              disabled={pendingAction !== null}
            />
          )}
        </form.AppField>
      </FieldGroup>

      <AuthMethodTabs
        passwordLabel="Create password"
        passwordContent={
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void form.handleSubmit()
            }}
            noValidate
          >
            <FieldGroup>
              <form.AppField name="password">
                {(field) => (
                  <field.PasswordField
                    label="Password"
                    autoComplete="new-password"
                    icon={LockKeyholeIcon}
                    showStrength
                    disabled={pendingAction !== null}
                  />
                )}
              </form.AppField>

              <form.SubmitButton
                loading={pendingAction === 'password'}
                disabled={pendingAction !== null}
                className="w-full"
              >
                {passwordSubmitLabel}
              </form.SubmitButton>
            </FieldGroup>
          </form>
        }
        magicLinkContent={
          <form.Subscribe selector={(state) => state.values.email}>
            {(currentEmail) => (
              <MagicLinkForm
                externalEmail={currentEmail}
                disabled={pendingAction !== null}
                isSubmitting={pendingAction === 'magic-link'}
                sent={magicLinkSent}
                submitLabel={magicLinkSubmitLabel}
                sentDescription={magicLinkSentDescription}
                onSubmit={handleMagicLinkSignUp}
                onReset={
                  isEmailLocked
                    ? undefined
                    : () => {
                        setMagicLinkSent(false)
                        setAuthError(null)
                      }
                }
              />
            )}
          </form.Subscribe>
        }
      />

      <Separator />

      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Already have an account?</span>
        <Link
          to="/login"
          search={signInReturnTo ? { returnTo: signInReturnTo } : undefined}
          className="font-medium text-primary underline underline-offset-4"
        >
          {signInLinkLabel}
        </Link>
      </div>
    </form.AppForm>
  )
}
