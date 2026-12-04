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

export function stepLabel(step: ViewerStep): string {
  return STEP_LABEL[step]
}

export type LoadingStepState = 'done' | 'current' | 'upcoming'

export interface LoadingStepItem {
  id: 'finding' | 'connecting' | 'downloading' | 'ready'
  label: string
  state: LoadingStepState
}

const STAGE_INDEX: Record<ViewerStep, number> = {
  [ViewerStep.UNSPECIFIED]: 0,
  [ViewerStep.FINDING_A_COPY]: 0,
  [ViewerStep.WAITING_IN_LINE]: 0,
  [ViewerStep.CONNECTING]: 1,
  [ViewerStep.TRYING_ANOTHER_COPY]: 1,
  [ViewerStep.DOWNLOADING]: 2,
  [ViewerStep.GETTING_READY_TO_PLAY]: 3,
  [ViewerStep.FINISHING_UP]: 3,
  [ViewerStep.READY]: 4,
  [ViewerStep.UNAVAILABLE]: -1,
}

// Ordered stages for the loading checklist, with done/current/upcoming state for each.
export function loadingSteps(step: ViewerStep): LoadingStepItem[] {
  const activeIndex = STAGE_INDEX[step]
  const definitions: Array<{
    id: LoadingStepItem['id']
    label: string
  }> = [
    {
      id: 'finding',
      label:
        step === ViewerStep.WAITING_IN_LINE
          ? STEP_LABEL[ViewerStep.WAITING_IN_LINE]
          : STEP_LABEL[ViewerStep.FINDING_A_COPY],
    },
    {
      id: 'connecting',
      label:
        step === ViewerStep.TRYING_ANOTHER_COPY
          ? STEP_LABEL[ViewerStep.TRYING_ANOTHER_COPY]
          : STEP_LABEL[ViewerStep.CONNECTING],
    },
    {
      id: 'downloading',
      label: STEP_LABEL[ViewerStep.DOWNLOADING],
    },
    {
      id: 'ready',
      label:
        step === ViewerStep.FINISHING_UP
          ? STEP_LABEL[ViewerStep.FINISHING_UP]
          : STEP_LABEL[ViewerStep.GETTING_READY_TO_PLAY],
    },
  ]
  return definitions.map((item, index) => ({
    ...item,
    state:
      activeIndex < 0
        ? 'upcoming'
        : index < activeIndex
          ? 'done'
          : index === activeIndex
            ? 'current'
            : 'upcoming',
  }))
}

// Coarse overall progress (0 to 100) across the loading stages, interpolating during Downloading.
export function overallProgress(step: ViewerStep, percent?: number): number {
  switch (step) {
    case ViewerStep.UNSPECIFIED:
      return 5
    case ViewerStep.FINDING_A_COPY:
      return 10
    case ViewerStep.WAITING_IN_LINE:
      return 15
    case ViewerStep.CONNECTING:
    case ViewerStep.TRYING_ANOTHER_COPY:
      return 30
    case ViewerStep.DOWNLOADING: {
      const clamped = Math.min(100, Math.max(0, percent ?? 0))
      return 35 + Math.round(clamped * 0.5)
    }
    case ViewerStep.GETTING_READY_TO_PLAY:
      return 90
    case ViewerStep.FINISHING_UP:
      return 95
    case ViewerStep.READY:
      return 100
    case ViewerStep.UNAVAILABLE:
      return 0
  }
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
