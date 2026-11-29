import * as React from 'react'
import {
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@lumavault/ui/components/ui/tabs'
import { Link, useRouter } from '@tanstack/react-router'
import { zodFieldErrors } from '#/lib/format'
import { MailIcon } from 'lucide-react'

export interface InviteAuthFormProps {
  email: string
  invitePath: string
  isNewHousehold: boolean
}

export function InviteAuthForm({
  email,
  invitePath,
  isNewHousehold,
}: InviteAuthFormProps) {
  const router = useRouter()
  const authClient = useAuthClient()
  const authConfig = useAuthConfig()
  const refreshViewer = useRefreshViewer()

  const [name, setName] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [fieldErrors, setFieldErrors] = React.useState<{
    name?: string
    password?: string
  }>({})
  const [authError, setAuthError] = React.useState<string | null>(null)
  const [authPending, setAuthPending] = React.useState<
    'password' | 'magic-link' | null
  >(null)
  const [magicLinkSent, setMagicLinkSent] = React.useState(false)

  async function handlePasswordSignUp(
    event: React.SubmitEvent<HTMLFormElement>,
  ) {
    event.preventDefault()
    const parsed = signUpPasswordSchema.safeParse({ name, email, password })
    if (!parsed.success) {
      setFieldErrors(zodFieldErrors<'name' | 'password'>(parsed.error))
      return
    }
    setFieldErrors({})
    setAuthError(null)
    setAuthPending('password')
    try {
      const result = await authClient.signUp.email(parsed.data)
      if (result.error) {
        setAuthError(mapAuthError(result.error))
        return
      }
      await refreshViewer()
      if (!isNewHousehold) {
        // Sign-up joins the newest pending member invite for this email, which may not be this link.
        await router.navigate({ to: '/', replace: true })
      }
    } catch (err) {
      setAuthError(mapAuthError(err))
    } finally {
      setAuthPending(null)
    }
  }

  async function handleMagicLinkSignUp(
    event: React.SubmitEvent<HTMLFormElement>,
  ) {
    event.preventDefault()
    setAuthError(null)
    setMagicLinkSent(false)
    setAuthPending('magic-link')
    const portalBase = authConfig.portalUrl.replace(/\/+$/, '')
    const inviteFullUrl = `${portalBase}${invitePath}`
    try {
      const result = await authClient.signIn.magicLink({
        email,
        name: name.trim() || undefined,
        callbackURL: inviteFullUrl,
        newUserCallbackURL: isNewHousehold ? inviteFullUrl : `${portalBase}/`,
        errorCallbackURL: inviteFullUrl,
      })
      if (result.error) {
        setAuthError(mapAuthError(result.error))
        return
      }
      setMagicLinkSent(true)
    } catch (err) {
      setAuthError(mapAuthError(err))
    } finally {
      setAuthPending(null)
    }
  }

  return (
    <>
      {authError ? (
        <StatusAlert variant="destructive" description={authError} />
      ) : null}

      <FieldGroup>
        <FormField id="invite-email" label="Email">
          <Input id="invite-email" type="email" value={email} disabled />
        </FormField>

        <FormField id="invite-name" label="Your name" error={fieldErrors.name}>
          <Input
            id="invite-name"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={Boolean(fieldErrors.name) || undefined}
            disabled={authPending !== null}
          />
        </FormField>
      </FieldGroup>

      <Tabs defaultValue="password">
        <TabsList className="w-full">
          <TabsTrigger value="password" className="flex-1">
            Create password
          </TabsTrigger>
          <TabsTrigger value="magic-link" className="flex-1">
            Magic link
          </TabsTrigger>
        </TabsList>

        <TabsContent value="password" className="pt-4">
          <form onSubmit={(e) => void handlePasswordSignUp(e)} noValidate>
            <FieldGroup>
              <FormField
                id="invite-password"
                label="Password"
                error={fieldErrors.password}
              >
                <PasswordInput
                  id="invite-password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={Boolean(fieldErrors.password) || undefined}
                  disabled={authPending !== null}
                />
              </FormField>

              <LoadingButton
                type="submit"
                loading={authPending === 'password'}
                disabled={authPending !== null}
                className="w-full"
              >
                Create account and continue
              </LoadingButton>
            </FieldGroup>
          </form>
        </TabsContent>

        <TabsContent value="magic-link" className="pt-4">
          {magicLinkSent ? (
            <StatusAlert
              icon={<MailIcon />}
              title="Check your email"
              description={`We sent a sign-in link to ${email}. Open it to finish accepting your invite.`}
            />
          ) : (
            <form onSubmit={(e) => void handleMagicLinkSignUp(e)} noValidate>
              <FieldGroup>
                <LoadingButton
                  type="submit"
                  loading={authPending === 'magic-link'}
                  disabled={authPending !== null}
                  icon={<MailIcon data-icon="inline-start" />}
                  className="w-full"
                >
                  Send invite sign-in link
                </LoadingButton>
              </FieldGroup>
            </form>
          )}
        </TabsContent>
      </Tabs>

      <Separator />

      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Already have an account?</span>
        <Link
          to="/login"
          search={{ returnTo: invitePath }}
          className="font-medium text-primary underline underline-offset-4"
        >
          Sign in to accept
        </Link>
      </div>
    </>
  )
}
