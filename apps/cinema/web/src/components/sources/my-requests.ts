import {
  CinemaSourcesService,
  ViewerStep,
  type MyRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  createConnectQueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from '@lumavault/ui/rpc'
import { REQUEST_STATUS_REFRESH_MS } from '#/components/sources/constants'
import { toast } from 'sonner'

// The only words a viewer sees for a request's step.
const STEP_LABEL: Record<ViewerStep, string> = {
  [ViewerStep.UNSPECIFIED]: 'Requested',
  [ViewerStep.WAITING_IN_LINE]: 'Waiting in line',
  [ViewerStep.FINDING_A_COPY]: 'Finding a copy',
  [ViewerStep.CONNECTING]: 'Connecting',
  [ViewerStep.DOWNLOADING]: 'Downloading',
  [ViewerStep.GETTING_READY_TO_PLAY]: 'Getting ready to play',
  [ViewerStep.FINISHING_UP]: 'Finishing up',
  [ViewerStep.READY]: 'Ready',
  [ViewerStep.UNAVAILABLE]: 'Unavailable',
  [ViewerStep.TRYING_ANOTHER_COPY]: 'Trying another copy',
}

export function stepLabel(step: ViewerStep, percent?: number): string {
  const label = STEP_LABEL[step]
  return step === ViewerStep.DOWNLOADING && percent !== undefined
    ? `${label} ${percent}%`
    : label
}

export function isActiveStep(step: ViewerStep): boolean {
  return step !== ViewerStep.READY && step !== ViewerStep.UNAVAILABLE
}

export type RequestGroup =
  | { kind: 'movie'; request: MyRequest }
  | {
      kind: 'series'
      tmdbSeriesId: number
      seriesTitle: string
      episodes: MyRequest[]
    }

function episodeOf(request: MyRequest) {
  return request.target?.target.case === 'episode'
    ? request.target.target.value
    : undefined
}

// Keeps the server's newest-first order, placing each series where its newest episode falls,
// with its episodes in season and episode order.
export function groupRequests(requests: MyRequest[]): RequestGroup[] {
  const groups: RequestGroup[] = []
  const bySeries = new Map<number, Extract<RequestGroup, { kind: 'series' }>>()
  for (const request of requests) {
    const episode = episodeOf(request)
    if (!episode) {
      groups.push({ kind: 'movie', request })
      continue
    }
    let group = bySeries.get(episode.tmdbSeriesId)
    if (!group) {
      group = {
        kind: 'series',
        tmdbSeriesId: episode.tmdbSeriesId,
        seriesTitle: request.seriesTitle || request.displayTitle,
        episodes: [],
      }
      bySeries.set(episode.tmdbSeriesId, group)
      groups.push(group)
    }
    group.episodes.push(request)
  }
  for (const group of bySeries.values()) {
    group.episodes.sort((a, b) => {
      const x = episodeOf(a)
      const y = episodeOf(b)
      return (
        (x?.seasonNumber ?? 0) - (y?.seasonNumber ?? 0) ||
        (x?.episodeNumber ?? 0) - (y?.episodeNumber ?? 0)
      )
    })
  }
  return groups
}

// Lists the caller's requests, and keeps refreshing while any of them is on its way.
export function useMyRequests() {
  return useQuery(
    CinemaSourcesService.method.listMyRequests,
    {},
    {
      refetchInterval: (current) =>
        current.state.data?.requests.some((request) =>
          isActiveStep(request.step),
        )
          ? REQUEST_STATUS_REFRESH_MS
          : false,
    },
  )
}

interface CancelCallbacks {
  onSuccess?: () => void
  onSettled?: () => void
}

// Withdraws an active request or dismisses a finished one, then reloads the list and statuses.
export function useCancelMyRequest(
  errorMessage = "Couldn't update this request.",
) {
  const queryClient = useQueryClient()
  const mutation = useMutation(CinemaSourcesService.method.cancelMyRequest, {
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaSourcesService.method.getRequestStatuses,
            cardinality: 'finite',
          }),
        }),
        queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaSourcesService.method.listMyRequests,
            cardinality: 'finite',
          }),
        }),
      ]),
    onError: () => toast.error(errorMessage),
  })
  return {
    cancel: (requestId: string, callbacks?: CancelCallbacks) =>
      mutation.mutate({ requestId }, callbacks),
    pendingId: mutation.isPending ? mutation.variables.requestId : undefined,
  }
}
