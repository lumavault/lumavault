import { create } from '@bufbuild/protobuf'
import { createClient } from '@connectrpc/connect'
import {
  CinemaService,
  GetMyListIdsResponseSchema,
  type GetMyListIdsResponse,
  type TitleRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  createConnectQueryKey,
  useQuery,
  useQueryClient,
  useTransport,
} from '@lumavault/ui/rpc'
import { useMutation, useMutationState } from '@tanstack/react-query'
import { toast } from 'sonner'

export type MyListTitle = Exclude<TitleRef['target'], { case: undefined }>

// Press numbers order presses across every button, so the last one wins whichever answer arrives first.
interface MyListChange {
  title: MyListTitle
  saved: boolean
  press: number
}

const MY_LIST_MUTATION_KEY = ['cinema-my-list']
let lastPress = 0

const idsKey = createConnectQueryKey({
  schema: CinemaService.method.getMyListIds,
  cardinality: undefined,
})
const listKey = createConnectQueryKey({
  schema: CinemaService.method.listMyList,
  cardinality: undefined,
})

function isSaved(ids: GetMyListIdsResponse, title: MyListTitle) {
  const list = title.case === 'movieId' ? ids.movieIds : ids.seriesIds
  return list.includes(title.value)
}

function sameTitle(a: MyListTitle, b: MyListTitle) {
  return a.case === b.case && a.value === b.value
}

function withChange(ids: GetMyListIdsResponse, change: MyListChange) {
  const update = (list: string[]) => {
    const rest = list.filter((id) => id !== change.title.value)
    return change.saved ? [change.title.value, ...rest] : rest
  }
  return create(GetMyListIdsResponseSchema, {
    movieIds:
      change.title.case === 'movieId' ? update(ids.movieIds) : ids.movieIds,
    seriesIds:
      change.title.case === 'seriesId' ? update(ids.seriesIds) : ids.seriesIds,
  })
}

// Reads whether a title is on My List and saves or removes it. While a press is pending its state is shown
// over the fetched IDs, so a refetch started by another action, such as Watched, cannot undo it.
export function useMyList(title: MyListTitle) {
  const queryClient = useQueryClient()
  const transport = useTransport()
  const ids = useQuery(CinemaService.method.getMyListIds, {})
  const presses = useMutationState({
    filters: { mutationKey: MY_LIST_MUTATION_KEY },
    select: (mutation) => ({
      change: mutation.state.variables as MyListChange,
      pending: mutation.state.status === 'pending',
    }),
  })
  const mutation = useMutation({
    mutationKey: MY_LIST_MUTATION_KEY,
    mutationFn: async ({ title, saved }: MyListChange) => {
      const client = createClient(CinemaService, transport)
      const request = { title: { target: title } }
      if (saved) {
        await client.addToMyList(request)
      } else {
        await client.removeFromMyList(request)
      }
    },
    onMutate: () => queryClient.cancelQueries({ queryKey: idsKey }),
    onSuccess: (_, change) => {
      const newer = queryClient
        .getMutationCache()
        .findAll({ mutationKey: MY_LIST_MUTATION_KEY })
        .some((other) => {
          const variables = other.state.variables as MyListChange | undefined
          return (
            variables !== undefined &&
            sameTitle(variables.title, change.title) &&
            variables.press > change.press
          )
        })
      if (!newer) {
        queryClient.setQueriesData<GetMyListIdsResponse>(
          { queryKey: idsKey },
          (current) => (current ? withChange(current, change) : current),
        )
      }
    },
    onError: () => toast.error("Couldn't update My List."),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: idsKey }),
        queryClient.invalidateQueries({ queryKey: listKey }),
      ]),
  })

  // The last press wins: while the newest press for this title is pending it decides, and once it settles
  // its answer is already in the IDs.
  const latest = presses
    .filter((press) => sameTitle(press.change.title, title))
    .reduce<(typeof presses)[number] | undefined>(
      (newest, press) =>
        newest && newest.change.press > press.change.press ? newest : press,
      undefined,
    )
  const saved = latest?.pending
    ? latest.change.saved
    : ids.data
      ? isSaved(ids.data, title)
      : false

  return {
    saved,
    isReady: ids.isSuccess,
    toggle: () => {
      lastPress += 1
      mutation.mutate({ title, saved: !saved, press: lastPress })
    },
  }
}
