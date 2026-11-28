import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { viewerQueryKey } from '@lumavault/ui/household'
import { createConnectQueryKey, useQueryClient } from '@lumavault/ui/rpc'

// Invalidates both members and viewer, since role, ownership, and invite changes touch both.
export function useRefreshHousehold() {
  const queryClient = useQueryClient()
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: IamService.method.listMembers,
          cardinality: 'finite',
        }),
      }),
      queryClient.invalidateQueries({ queryKey: viewerQueryKey() }),
    ])
  }
}
