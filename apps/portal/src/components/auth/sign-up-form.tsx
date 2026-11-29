import * as React from 'react'
import {
  magicLinkSchema,
  mapAuthError,
  signUpPasswordSchema,
  useAuthClient,
  useAuthConfig,
  useRefreshViewer,
} from '@lumavault/ui/auth'
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { PasswordInput } from '@lumavault/ui/components/ui/custom/inputs/password-input'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Input } from '@lumavault/ui/components/ui/input'
import { Separator } from '@lumavault/ui/components/ui/separator'
import { Link } from '@tanstack/react-router'
import { zodFieldErrors } from '#/lib/format'

import { AuthMethodTabs } from './auth-method-tabs'
import { MagicLinkForm } from './magic-link-form'

export interface SignUpFormProps {
  lockedEmail?: string
  idPrefix?: string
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
  idPrefix = 'signup',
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

  const [emailInput, setEmailInput] = React.useState('')
  const [name, setName] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [fieldErrors, setFieldErrors] = React.useState<{
    email?: string
    name?: string
    password?: string
  }>({})
  const [authError, setAuthError] = React.useState<string | null>(null)
  const [pendingAction, setPendingAction] = React.useState<
    'password' | 'magic-link' | null
  >(null)
  const [magicLinkSent, setMagicLinkSent] = React.useState(false)

  const isEmailLocked = lockedEmail !== undefined
  const email = isEmailLocked ? lockedEmail : emailInput
  const emailId = `${idPrefix}-email`
  const nameId = `${idPrefix}-name`
  const passwordId = `${idPrefix}-password`

  async function handlePasswordSignUp(
    event: React.SubmitEvent<HTMLFormElement>,
  ) {
    event.preventDefault()
    const parsed = signUpPasswordSchema.safeParse({ name, email, password })
    if (!parsed.success) {
      setFieldErrors(
        zodFieldErrors<'email' | 'name' | 'password'>(parsed.error),
      )
      return
    }
    setFieldErrors({})
    setAuthError(null)
    setPendingAction('password')
    try {
      const result = await authClient.signUp.email(parsed.data)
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
  }

  async function handleMagicLinkSignUp(submittedEmail: string) {
    if (!isEmailLocked) {
      const parsed = magicLinkSchema.safeParse({ email: submittedEmail })
      if (!parsed.success) {
        setFieldErrors({
          email: parsed.error.issues[0]?.message ?? 'Enter a valid email.',
        })
        return
      }
      setFieldErrors({})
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
        name: name.trim() || undefined,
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
    <>
      {authError ? (
        <StatusAlert variant="destructive" description={authError} />
      ) : null}

      <FieldGroup>
        <FormField id={emailId} label="Email" error={fieldErrors.email}>
          <Input
            id={emailId}
            type="email"
            autoComplete="email"
            value={email}
            onChange={
              isEmailLocked ? undefined : (e) => setEmailInput(e.target.value)
            }
            aria-invalid={Boolean(fieldErrors.email) || undefined}
            disabled={isEmailLocked || pendingAction !== null}
          />
        </FormField>

        <FormField id={nameId} label="Your name" error={fieldErrors.name}>
          <Input
            id={nameId}
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={Boolean(fieldErrors.name) || undefined}
            disabled={pendingAction !== null}
          />
        </FormField>
      </FieldGroup>

      <AuthMethodTabs
        passwordLabel="Create password"
        passwordContent={
          <form onSubmit={(e) => void handlePasswordSignUp(e)} noValidate>
            <FieldGroup>
              <FormField
                id={passwordId}
                label="Password"
                error={fieldErrors.password}
              >
                <PasswordInput
                  id={passwordId}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={Boolean(fieldErrors.password) || undefined}
                  disabled={pendingAction !== null}
                />
              </FormField>

              <LoadingButton
                type="submit"
                loading={pendingAction === 'password'}
                disabled={pendingAction !== null}
                className="w-full"
              >
                {passwordSubmitLabel}
              </LoadingButton>
            </FieldGroup>
          </form>
        }
        magicLinkContent={
          <MagicLinkForm
            externalEmail={email}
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
    </>
  )
}
