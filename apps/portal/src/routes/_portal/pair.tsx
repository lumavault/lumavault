import * as React from 'react'
import { Code, ConnectError } from '@connectrpc/connect'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { useViewer } from '@lumavault/ui/household'
import { useMutation } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { PAIRING_CODE_LENGTH } from '#/components/pair/constants'
import { PairTvCard } from '#/components/pair/pair-tv-card'
import { resolveAppReturnTarget } from '#/components/pair/pairing'
import { rpcErrorMessage } from '#/lib/format'
import { TvIcon } from 'lucide-react'

function mapPairingError(err: unknown): string {
  if (err instanceof ConnectError && err.code === Code.NotFound) {
    return 'That code is wrong, expired, or already used. Check the device and try again.'
  }
  return rpcErrorMessage(err, 'Could not approve pairing. Please try again.')
}

function PairPage() {
  const search = Route.useSearch()
  const viewer = useViewer()
  const approvePairing = useMutation(IamService.method.approvePairing)
  const [approvedDevice, setApprovedDevice] = React.useState<string | null>(
    null,
  )
  const household = viewer.household
  const canApprove = Boolean(household || viewer.isSuperAdmin)
  const returnTarget = resolveAppReturnTarget(search.app)

  function handleSubmit(code: string) {
    approvePairing.mutate(
      { code },
      {
        onSuccess: (res) => {
          setApprovedDevice(res.deviceName || returnTarget?.label || 'Apple TV')
          if (returnTarget) {
            window.location.assign(returnTarget.url)
          }
        },
      },
    )
  }

  const title = returnTarget
    ? `Sign in to ${returnTarget.label}`
    : 'Pair Apple TV'
  const description = returnTarget
    ? `Approve sign-in for ${returnTarget.label}.${household ? ` It will open in ${household.name}.` : ''}`
    : `Enter the ${PAIRING_CODE_LENGTH}-character code shown on your TV.${household ? ` It will open in ${household.name}.` : ''}`

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <PageHeader icon={TvIcon} title={title} description={description} />

      {!canApprove ? (
        <EmptyState
          icon={<TvIcon />}
          title="Join a household first"
          description="You need to belong to a household before pairing a device."
        />
      ) : (
        <PairTvCard
          householdName={household?.name ?? null}
          initialCode={search.code}
          returnTarget={returnTarget}
          approvedDevice={approvedDevice}
          isSubmitting={approvePairing.isPending}
          error={
            approvePairing.error ? mapPairingError(approvePairing.error) : null
          }
          onSubmit={handleSubmit}
          onCodeChange={() => approvePairing.reset()}
          onReset={() => {
            setApprovedDevice(null)
            approvePairing.reset()
          }}
        />
      )}
    </div>
  )
}

export const Route = createFileRoute('/_portal/pair')({
  validateSearch: (search: Record<string, unknown>) => ({
    code: typeof search.code === 'string' ? search.code : undefined,
    app: typeof search.app === 'string' ? search.app : undefined,
  }),
  component: PairPage,
})
