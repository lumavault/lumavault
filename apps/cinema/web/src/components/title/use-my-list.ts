import { createClient } from '@connectrpc/connect'
import {
  CatalogKind,
  CinemaService,
  type GetMyListIdsResponse,
  type TmdbTitleRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  createConnectQueryKey,
  useQuery,
  useQueryClient,
  useTransport,
} from '@lumavault/ui/rpc'
import { useMutation, useMutationState } from '@tanstack/react-query'
import { toast } from 'sonner'

// A saved title's key. The kind is part of it, as a movie and a series can share a TMDB ID.
export type MyListTitle = Pick<TmdbTitleRef, 'kind' | 'tmdbId'>

interface MyListChange {
  title: MyListTitle
  saved: boolean
}

const MY_LIST_MUTATION_KEY = ['cinema-my-list']

const idsKey = createConnectQueryKey({
  schema: CinemaService.method.getMyListIds,
  cardinality: undefined,
})
const listKey = createConnectQueryKey({
  schema: CinemaService.method.listMyList,
  cardinality: undefined,
})
// Reads a save can change, as saving a title outside the library queues it for the viewer.
const requestKeys = [
  createConnectQueryKey({
    schema: CinemaSourcesService.method.getRequestStatuses,
    cardinality: undefined,
  }),
  createConnectQueryKey({
    schema: CinemaSourcesService.method.listMyRequests,
    cardinality: undefined,
  }),
  createConnectQueryKey({
    schema: CinemaService.method.getTitle,
    cardinality: undefined,
  }),
  createConnectQueryKey({
    schema: CinemaService.method.getTitleSeason,
    cardinality: undefined,
  }),
]

function isSaved(ids: GetMyListIdsResponse, title: MyListTitle) {
  const list =
    title.kind === CatalogKind.MOVIE ? ids.movieTmdbIds : ids.seriesTmdbIds
  return list.includes(title.tmdbId)
}

function sameTitle(a: MyListTitle, b: MyListTitle) {
  return a.kind === b.kind && a.tmdbId === b.tmdbId
}

// Reads whether a title is on My List and saves or removes it. While a press is pending its state is shown
// over the fetched IDs, so a refetch started by another action, such as Watched, cannot undo it.
export function useMyList(title: MyListTitle) {
  const queryClient = useQueryClient()
  const transport = useTransport()
  const ids = useQuery(CinemaService.method.getMyListIds, {})
  const pending = useMutationState({
    filters: { mutationKey: MY_LIST_MUTATION_KEY, status: 'pending' },
    select: (mutation) => mutation.state.variables as MyListChange | undefined,
  })
  const mutation = useMutation({
    mutationKey: MY_LIST_MUTATION_KEY,
    // Presses for one title run one at a time, so the server ends in the state of the last press.
    scope: { id: `cinema-my-list-${title.kind}-${title.tmdbId}` },
    mutationFn: async ({ title, saved }: MyListChange) => {
      const client = createClient(CinemaService, transport)
      const request = { title }
      if (saved) {
        await client.addToMyList(request)
      } else {
        await client.removeFromMyList(request)
      }
    },
    // Another pending press may be waiting on its IDs refetch; cancelling that would show stale IDs.
    onMutate: () =>
      queryClient.isMutating({ mutationKey: MY_LIST_MUTATION_KEY }) > 1
        ? undefined
        : queryClient.cancelQueries({ queryKey: idsKey }),
    onError: () => toast.error("Couldn't update My List."),
    onSuccess: (_, { saved }) => {
      // Not awaited, so the press settles without waiting on the title page.
      if (saved) {
        for (const queryKey of requestKeys) {
          void queryClient.invalidateQueries({ queryKey })
        }
      }
    },
    // Returning the refetch keeps the press pending until fresh IDs arrive, so the state never flickers back.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: idsKey }),
        queryClient.invalidateQueries({ queryKey: listKey }),
      ]),
  })

  // Pending presses are in press order, so the last one for this title decides.
  const latest = pending.findLast(
    (change) => change !== undefined && sameTitle(change.title, title),
  )
  const saved = latest
    ? latest.saved
    : ids.data
      ? isSaved(ids.data, title)
      : false

  return {
    saved,
    isReady: ids.data !== undefined,
    toggle: () => mutation.mutate({ title, saved: !saved }),
  }
}
