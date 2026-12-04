import { createFileRoute } from '@tanstack/react-router'
import { useMyRequests } from '#/components/sources/my-requests'
import { RequestsPage } from '#/components/sources/requests-page'

function RequestsRoute() {
  const query = useMyRequests()
  return (
    <RequestsPage
      requests={query.data?.requests}
      isError={query.isError}
      onRetry={() => void query.refetch()}
    />
  )
}

export const Route = createFileRoute('/_cinema/_shell/requests')({
  component: RequestsRoute,
})
