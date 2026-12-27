import * as React from 'react'
import {
  buildPortalLoginUrl,
  isSameOriginReturnUrl,
  mapAuthError,
  useAuthClient,
  useAuthConfig,
  useRefreshViewer,
} from '@lumavault/ui/auth'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Separator } from '@lumavault/ui/components/ui/separator'
import { FingerprintPatternIcon } from 'lucide-react'

import { AuthMethodTabs } from './auth-method-tabs'
import { MagicLinkForm } from './magic-link-form'
import {
  PasswordSignInForm,
  type PasswordSignInValues,
} from './password-sign-in-form'

export interface LoginFormProps {
  destination: string
  validatedReturn: string | null
  urlError?: string | null
  notice?: string
}

export function LoginForm({
  destination,
  validatedReturn,
  urlError,
  notice,
}: LoginFormProps) {
  const authClient = useAuthClient()
  const authConfig = useAuthConfig()
  const refreshViewer = useRefreshViewer()

  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [pendingAction, setPendingAction] = React.useState<
    'password' | 'magic-link' | 'passkey' | null
  >(null)
  const [magicLinkSent, setMagicLinkSent] = React.useState(false)
  // Hidden tab panels unmount, so focus the Email field only on first load, not when the Password tab remounts.
  const [autoFocusEmail, setAutoFocusEmail] = React.useState(true)

  async function handlePasswordSubmit(values: PasswordSignInValues) {
    setSubmitError(null)
    setPendingAction('password')
    try {
      const result = await authClient.signIn.email(values)
      if (result.error) {
        setSubmitError(mapAuthError(result.error))
        return
      }
      await refreshViewer()
    } catch (err) {
      setSubmitError(mapAuthError(err))
    } finally {
      setPendingAction(null)
    }
  }

  async function handleMagicLinkSubmit(email: string) {
    setSubmitError(null)
    setMagicLinkSent(false)
    setPendingAction('magic-link')

    const portalBase = authConfig.portalUrl.replace(/\/+$/, '')
    const callbackURL = isSameOriginReturnUrl(destination)
      ? `${portalBase}${destination}`
      : destination
    const errorCallbackURL = buildPortalLoginUrl(
      authConfig.portalUrl,
      validatedReturn,
    )

    try {
      const result = await authClient.signIn.magicLink({
        email,
        callbackURL,
        errorCallbackURL,
      })
      if (result.error) {
        setSubmitError(mapAuthError(result.error))
        return
      }
      setMagicLinkSent(true)
    } catch (err) {
      setSubmitError(mapAuthError(err))
    } finally {
      setPendingAction(null)
    }
  }

  async function handlePasskeySignIn() {
    setSubmitError(null)
    setPendingAction('passkey')
    try {
      const result = await authClient.signIn.passkey()
      if (result.error) {
        setSubmitError(mapAuthError(result.error))
        return
      }
      await refreshViewer()
    } catch (err) {
      setSubmitError(mapAuthError(err))
    } finally {
      setPendingAction(null)
    }
  }

  const activeError =
    submitError ?? (pendingAction || magicLinkSent ? null : urlError)

  return (
    <>
      {notice === 'setup-complete' ? (
        <StatusAlert
          variant="success"
          title="Setup complete"
          description="Your server and household are ready. Sign in below to continue."
        />
      ) : notice === 'password-reset' ? (
        <StatusAlert
          variant="success"
          title="Password updated"
          description="Your password has been reset. Sign in below with your new password."
        />
      ) : null}

      {activeError ? (
        <StatusAlert variant="destructive" description={activeError} />
      ) : null}

      <AuthMethodTabs
        onValueChange={() => setAutoFocusEmail(false)}
        passwordContent={
          <PasswordSignInForm
            autoFocusEmail={autoFocusEmail}
            disabled={pendingAction !== null}
            isSubmitting={pendingAction === 'password'}
            returnTo={validatedReturn}
            onSubmit={handlePasswordSubmit}
          />
        }
        magicLinkContent={
          <MagicLinkForm
            disabled={pendingAction !== null}
            isSubmitting={pendingAction === 'magic-link'}
            sent={magicLinkSent}
            onSubmit={handleMagicLinkSubmit}
            onReset={() => {
              setMagicLinkSent(false)
              setSubmitError(null)
            }}
          />
        }
      />

      <div className="relative flex items-center py-1">
        <Separator className="flex-1" />
        <span className="px-3 text-[0.625rem] font-medium tracking-widest text-muted-foreground uppercase">
          or
        </span>
        <Separator className="flex-1" />
      </div>

      <LoadingButton
        type="button"
        variant="outline"
        className="w-full"
        loading={pendingAction === 'passkey'}
        disabled={pendingAction !== null}
        icon={<FingerprintPatternIcon data-icon="inline-start" />}
        onClick={() => void handlePasskeySignIn()}
      >
        Sign in with a passkey
      </LoadingButton>
    </>
  )
}
