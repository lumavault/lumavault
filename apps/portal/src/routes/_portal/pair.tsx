import * as React from 'react'
import { Code, ConnectError } from '@connectrpc/connect'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { useViewer } from '@lumavault/ui/household'
import { useMutation } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { PAIRING_CODE_LENGTH, PairTvCard } from '#/components/pair/pair-tv-card'
import { rpcErrorMessage } from '#/lib/format'
import { TvIcon } from 'lucide-react'

function mapPairingError(err: unknown): string {
  if (err instanceof ConnectError && err.code === Code.NotFound) {
    return 'That code is wrong, expired, or already used. Check the TV and try again.'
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

  function handleSubmit(code: string) {
    approvePairing.mutate(
      { code },
      {
        onSuccess: (res) => {
          setApprovedDevice(res.deviceName || 'Apple TV')
        },
      },
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <PageHeader
        title="Pair Apple TV"
        description={`Enter the ${PAIRING_CODE_LENGTH}-character code shown on your TV.${household ? ` It will open in ${household.name}.` : ''}`}
      />

      {!household ? (
        <EmptyState
          icon={<TvIcon />}
          title="Join a household first"
          description="You need to belong to a household before pairing an Apple TV."
        />
      ) : (
        <PairTvCard
          householdName={household.name}
          initialCode={search.code}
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
  }),
  component: PairPage,
})
