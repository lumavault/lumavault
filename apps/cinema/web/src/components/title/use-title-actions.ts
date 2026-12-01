import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  createConnectQueryKey,
  useMutation,
  useQueryClient,
} from '@lumavault/ui/rpc'
import type { PlayTarget } from '#/components/title/play-link'
import { goToUrl } from '#/lib/navigation'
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

// Asks for a short-lived download link and hands it to the browser, which saves the file.
export function useDownload() {
  const mutation = useMutation(CinemaService.method.getDownload, {
    onSuccess: (response) => goToUrl(response.url),
    onError: () => toast.error("Couldn't start the download."),
  })

  return {
    download: (target: PlayTarget) => mutation.mutate({ target: { target } }),
    isPending: mutation.isPending,
  }
}
