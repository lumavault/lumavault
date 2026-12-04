import type { MyRequest } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import { Link } from '@tanstack/react-router'
import { RequestsList } from '#/components/sources/requests-list'
import { InboxIcon } from 'lucide-react'

interface RequestsPageProps {
  requests: MyRequest[] | undefined
  isError: boolean
  onRetry: () => void
}

function RequestsBody({ requests, isError, onRetry }: RequestsPageProps) {
  if (isError) {
    return (
      <EmptyState
        title="Couldn't load your requests"
        description="Check your connection and try again."
      >
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </EmptyState>
    )
  }
  if (!requests) {
    return (
      <div className="flex justify-center py-16">
        <Spinner className="size-6" />
      </div>
    )
  }
  if (requests.length === 0) {
    return (
      <EmptyState
        icon={<InboxIcon />}
        title="No requests yet"
        description="Titles you request on Discover show up here."
      >
        <Button render={<Link to="/discover" />}>Go to Discover</Button>
      </EmptyState>
    )
  }
  return <RequestsList requests={requests} />
}

// Everything the viewer asked for: what is on its way, ready, or unavailable.
export function RequestsPage(props: RequestsPageProps) {
  return (
    <div className="mx-auto max-w-3xl px-4 pt-24 pb-16 sm:px-8">
      <h1 className="mb-6 text-3xl font-bold tracking-tight">Requests</h1>
      <RequestsBody {...props} />
    </div>
  )
}
