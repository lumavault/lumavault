import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  createConnectQueryKey,
  useMutation,
  useQueryClient,
} from '@lumavault/ui/rpc'
import type { PlayTarget } from '#/components/title/play-link'
import { toast } from 'sonner'

// Marks a movie or episode watched or unwatched, then refreshes every Cinema view that shows progress.
export function useSetWatched() {
  const queryClient = useQueryClient()
  const mutation = useMutation(CinemaService.method.setWatched, {
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaService,
          cardinality: undefined,
        }),
      }),
    onError: () => toast.error("Couldn't update what you've watched."),
  })

  return {
    setWatched: (target: PlayTarget, watched: boolean) =>
      mutation.mutate({ target: { target }, watched }),
    isPending: mutation.isPending,
  }
}
