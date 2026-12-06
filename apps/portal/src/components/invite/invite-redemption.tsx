import * as React from 'react'
import {
  IamService,
  InviteKind,
  type InviteRef,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  mapMagicLinkUrlError,
  useRefreshViewer,
  useSignOut,
} from '@lumavault/ui/auth'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { FullScreenSpinner } from '@lumavault/ui/components/ui/custom/page-states'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { roleLabel, useViewer } from '@lumavault/ui/household'
import { useMutation, useQuery } from '@lumavault/ui/rpc'
import { Link, useRouter } from '@tanstack/react-router'
import { AuthCard } from '#/components/auth/auth-card'
import { SignUpForm } from '#/components/auth/sign-up-form'
import { formatDate, rpcErrorMessage } from '#/lib/format'
import { AlertCircleIcon, Link2OffIcon, LogOutIcon } from 'lucide-react'

import { InviteAcceptForm } from './invite-accept-form'

export function inviteSearch(search: Record<string, unknown>) {
  return {
    error: typeof search.error === 'string' ? search.error : undefined,
  }
}

interface InviteUnavailableCardProps {
  message: string
  isAuthenticated: boolean
}

function InviteUnavailableCard({
  message,
  isAuthenticated,
}: InviteUnavailableCardProps) {
  return (
    <AuthCard
      title="Invite unavailable"
      description="This invite link cannot be used right now."
      footer={
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link to={isAuthenticated ? '/' : '/login'} />}
        >
          {isAuthenticated ? 'Go to Portal' : 'Go to sign in'}
        </Button>
      }
    >
      <StatusAlert
        variant="destructive"
        icon={<Link2OffIcon />}
        description={message}
      />
    </AuthCard>
  )
}

interface WrongAccountNoticeProps {
  signedInEmail: string
  inviteEmail: string
  invitePath: string
}

function WrongAccountNotice({
  signedInEmail,
  inviteEmail,
  invitePath,
}: WrongAccountNoticeProps) {
  const router = useRouter()
  const signOutAuth = useSignOut()

  async function handleSignOut() {
    if (await signOutAuth.signOut()) {
      await router.navigate({ to: '/login', search: { returnTo: invitePath } })
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <StatusAlert
        variant="destructive"
        title="Wrong account"
        description={`You are signed in as ${signedInEmail}, but this invite is for ${inviteEmail}. Sign out and switch accounts to accept it.`}
      />
      {signOutAuth.error ? (
        <StatusAlert variant="destructive" description={signOutAuth.error} />
      ) : null}
      <LoadingButton
        variant="outline"
        loading={signOutAuth.isPending}
        icon={<LogOutIcon data-icon="inline-start" />}
        onClick={() => void handleSignOut()}
      >
        Sign out and switch account
      </LoadingButton>
    </div>
  )
}

interface AlreadyInHouseholdNoticeProps {
  householdName: string
}

function AlreadyInHouseholdNotice({
  householdName,
}: AlreadyInHouseholdNoticeProps) {
  return (
    <div className="flex flex-col gap-4">
      <StatusAlert
        icon={<AlertCircleIcon />}
        title="Already in a household"
        description={`You already belong to ${householdName}. Moving between households is not supported yet.`}
      />
      <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
        Back to Portal
      </Button>
    </div>
  )
}

export interface InviteRedemptionProps {
  inviteRef: InviteRef['invite']
  invitePath: string
  urlError?: string
}

export function InviteRedemption({
  inviteRef,
  invitePath,
  urlError,
}: InviteRedemptionProps) {
  const router = useRouter()
  const refreshViewer = useRefreshViewer()
  const viewer = useViewer()
  const joinHousehold = useMutation(IamService.method.joinHousehold)
  const inviteQuery = useQuery(IamService.method.getInvite, {
    invite: { invite: inviteRef },
  })

  const [joinError, setJoinError] = React.useState<string | null>(null)

  const inviteErrorMessage = inviteQuery.error
    ? rpcErrorMessage(inviteQuery.error, 'Could not load this invite.')
    : null

  if (inviteQuery.isPending || viewer.isPending) {
    return <FullScreenSpinner />
  }

  if (inviteErrorMessage || !inviteQuery.data) {
    return (
      <InviteUnavailableCard
        message={inviteErrorMessage ?? 'Invite not found.'}
        isAuthenticated={viewer.isAuthenticated}
      />
    )
  }

  const invite = inviteQuery.data
  const isNewHousehold = invite.kind === InviteKind.NEW_HOUSEHOLD
  const title = isNewHousehold
    ? 'Create your household'
    : `Join ${invite.householdName || 'household'}`
  const expiryText = invite.expiresAt ? formatDate(invite.expiresAt, '') : ''
  const mappedUrlError = mapMagicLinkUrlError(urlError)

  async function handleJoin(householdName: string) {
    setJoinError(null)
    try {
      await joinHousehold.mutateAsync({
        invite: { invite: inviteRef },
        householdName,
      })
      await refreshViewer()
      await router.navigate({ to: '/', replace: true })
    } catch (err) {
      setJoinError(
        rpcErrorMessage(err, 'Could not redeem this invite. Please try again.'),
      )
    }
  }

  const emailMatches =
    viewer.user?.email.toLowerCase() === invite.email.toLowerCase()

  function renderBody() {
    if (!viewer.isAuthenticated) {
      return (
        <SignUpForm
          lockedEmail={invite.email}
          callbackPath={invitePath}
          newUserCallbackPath={isNewHousehold ? invitePath : '/'}
          errorCallbackPath={invitePath}
          signInReturnTo={invitePath}
          signInLinkLabel="Sign in to accept"
          magicLinkSubmitLabel="Send invite sign-in link"
          magicLinkSentDescription={`We sent a sign-in link to ${invite.email}. Open it to finish accepting your invite.`}
          onPasswordSuccess={
            isNewHousehold
              ? undefined
              : async () => {
                  // Sign-up joins the newest pending member invite for this email, which may not be this link.
                  await router.navigate({ to: '/', replace: true })
                }
          }
        />
      )
    }

    if (!emailMatches) {
      return (
        <WrongAccountNotice
          signedInEmail={viewer.user?.email ?? ''}
          inviteEmail={invite.email}
          invitePath={invitePath}
        />
      )
    }

    if (viewer.hasHousehold) {
      return (
        <AlreadyInHouseholdNotice
          householdName={viewer.household?.name ?? ''}
        />
      )
    }

    return (
      <InviteAcceptForm
        isNewHousehold={isNewHousehold}
        submitLabel={isNewHousehold ? 'Create household' : title}
        isSubmitting={joinHousehold.isPending}
        error={joinError}
        onSubmit={handleJoin}
      />
    )
  }

  return (
    <AuthCard
      title={title}
      headerAction={<Badge variant="secondary">{roleLabel(invite.role)}</Badge>}
      description={
        <>
          {invite.inviterName
            ? `${invite.inviterName} invited ${invite.email}`
            : `Invite for ${invite.email}`}
          {expiryText ? ` · Expires ${expiryText}` : ''}
        </>
      }
    >
      {mappedUrlError ? (
        <StatusAlert variant="destructive" description={mappedUrlError} />
      ) : null}

      {renderBody()}
    </AuthCard>
  )
}
