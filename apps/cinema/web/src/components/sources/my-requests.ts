import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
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
import { seasonLabel, seasonOrder } from '#/lib/series'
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
  [ViewerStep.LOW_STORAGE]: 'Waiting for space',
  [ViewerStep.NO_SPACE]: 'Not enough space',
  [ViewerStep.WAITING_FOR_SPACE]: 'Waiting for space to download',
  [ViewerStep.CANCELLED]: 'Cancelled',
  [ViewerStep.WAITING_FOR_RELEASE]: 'Waiting for release',
  [ViewerStep.LOOKING_FOR_RELEASE]: 'Looking for release',
}

export function stepLabel(step: ViewerStep): string {
  return STEP_LABEL[step]
}

// Names who cancelled a download, when the server said who.
export function cancelledLabel(cancelledBy: string | undefined): string {
  return cancelledBy
    ? `Cancelled by ${cancelledBy}`
    : STEP_LABEL[ViewerStep.CANCELLED]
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
  [ViewerStep.WAITING_FOR_RELEASE]: 0,
  [ViewerStep.LOOKING_FOR_RELEASE]: 0,
  [ViewerStep.CONNECTING]: 1,
  [ViewerStep.TRYING_ANOTHER_COPY]: 1,
  [ViewerStep.WAITING_FOR_SPACE]: 1,
  [ViewerStep.DOWNLOADING]: 2,
  [ViewerStep.GETTING_READY_TO_PLAY]: 3,
  [ViewerStep.FINISHING_UP]: 3,
  [ViewerStep.LOW_STORAGE]: 3,
  [ViewerStep.READY]: 4,
  [ViewerStep.UNAVAILABLE]: -1,
  [ViewerStep.NO_SPACE]: -1,
  [ViewerStep.CANCELLED]: -1,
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
        step === ViewerStep.WAITING_IN_LINE ||
        step === ViewerStep.LOOKING_FOR_RELEASE
          ? STEP_LABEL[step]
          : STEP_LABEL[ViewerStep.FINDING_A_COPY],
    },
    {
      id: 'connecting',
      label:
        step === ViewerStep.TRYING_ANOTHER_COPY ||
        step === ViewerStep.WAITING_FOR_SPACE
          ? STEP_LABEL[step]
          : STEP_LABEL[ViewerStep.CONNECTING],
    },
    {
      id: 'downloading',
      label: STEP_LABEL[ViewerStep.DOWNLOADING],
    },
    {
      id: 'ready',
      label:
        step === ViewerStep.FINISHING_UP || step === ViewerStep.LOW_STORAGE
          ? STEP_LABEL[step]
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
    case ViewerStep.WAITING_FOR_RELEASE:
      return 5
    case ViewerStep.FINDING_A_COPY:
    case ViewerStep.LOOKING_FOR_RELEASE:
      return 10
    case ViewerStep.WAITING_IN_LINE:
      return 15
    case ViewerStep.CONNECTING:
    case ViewerStep.TRYING_ANOTHER_COPY:
    case ViewerStep.WAITING_FOR_SPACE:
      return 30
    case ViewerStep.DOWNLOADING: {
      const clamped = Math.min(100, Math.max(0, percent ?? 0))
      return 35 + Math.round(clamped * 0.5)
    }
    case ViewerStep.GETTING_READY_TO_PLAY:
      return 90
    case ViewerStep.FINISHING_UP:
    case ViewerStep.LOW_STORAGE:
      return 95
    case ViewerStep.READY:
      return 100
    case ViewerStep.UNAVAILABLE:
    case ViewerStep.NO_SPACE:
    case ViewerStep.CANCELLED:
      return 0
  }
}

export function isActiveStep(step: ViewerStep): boolean {
  return step !== ViewerStep.READY && !isEndedStep(step)
}

// Steps of a request that ended without a copy, so the title can be requested again.
export function isEndedStep(step: ViewerStep): boolean {
  return (
    step === ViewerStep.UNAVAILABLE ||
    step === ViewerStep.NO_SPACE ||
    step === ViewerStep.CANCELLED
  )
}

export interface RequestedSeason {
  seasonNumber: number
  episodes: MyRequest[]
}

export interface SeriesRequestGroup {
  kind: 'series'
  tmdbSeriesId: number
  seriesTitle: string
  posterUrl: string
  seasons: RequestedSeason[]
  episodes: MyRequest[]
}

export type RequestGroup =
  { kind: 'movie'; request: MyRequest } | SeriesRequestGroup

function episodeOf(request: MyRequest) {
  return request.target?.target.case === 'episode'
    ? request.target.target.value
    : undefined
}

// Keeps the server's newest-first order, placing each series where its newest episode falls,
// with its episodes grouped by season and ordered by season and episode number.
export function groupRequests(requests: MyRequest[]): RequestGroup[] {
  const groups: RequestGroup[] = []
  const bySeries = new Map<number, SeriesRequestGroup>()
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
        posterUrl: request.posterUrl,
        seasons: [],
        episodes: [],
      }
      bySeries.set(episode.tmdbSeriesId, group)
      groups.push(group)
    }
    if (!group.posterUrl && request.posterUrl) {
      group.posterUrl = request.posterUrl
    }
    group.episodes.push(request)
  }
  for (const group of bySeries.values()) {
    const bySeason = new Map<number, MyRequest[]>()
    for (const request of group.episodes) {
      const seasonNumber = episodeOf(request)?.seasonNumber ?? 0
      const list = bySeason.get(seasonNumber)
      if (list) {
        list.push(request)
      } else {
        bySeason.set(seasonNumber, [request])
      }
    }
    group.seasons = [...bySeason.entries()]
      .sort(([a], [b]) => seasonOrder(a) - seasonOrder(b))
      .map(([seasonNumber, episodes]) => ({
        seasonNumber,
        episodes: episodes.sort(
          (a, b) =>
            (episodeOf(a)?.episodeNumber ?? 0) -
            (episodeOf(b)?.episodeNumber ?? 0),
        ),
      }))
    group.episodes = group.seasons.flatMap((season) => season.episodes)
  }
  return groups
}

// Concise season and episode count for a series row or dialog header.
export function seriesCountLabel(group: SeriesRequestGroup): string {
  const count = group.episodes.length
  const episodesText = `${count} ${count === 1 ? 'episode' : 'episodes'}`
  if (group.seasons.length === 1) {
    return `${seasonLabel(group.seasons[0]!.seasonNumber)} · ${episodesText}`
  }
  return `${group.seasons.length} seasons · ${episodesText}`
}

// Plain-language summary of the steps across a series's requested episodes.
export function seriesStatusSummary(episodes: MyRequest[]): string {
  if (episodes.length === 1) {
    const only = episodes[0]!
    return stepLabel(only.step)
  }
  const active = episodes.filter((ep) => isActiveStep(ep.step)).length
  const ready = episodes.filter((ep) => ep.step === ViewerStep.READY).length
  const cancelled = episodes.filter(
    (ep) => ep.step === ViewerStep.CANCELLED,
  ).length
  const unavailable = episodes.filter(
    (ep) => isEndedStep(ep.step) && ep.step !== ViewerStep.CANCELLED,
  ).length
  if (ready === episodes.length) {
    return 'All ready'
  }
  const parts: string[] = []
  if (active > 0) parts.push(`${active} in progress`)
  if (ready > 0) parts.push(`${ready} ready`)
  if (unavailable > 0) parts.push(`${unavailable} unavailable`)
  if (cancelled > 0) parts.push(`${cancelled} cancelled`)
  return parts.join(' · ')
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
        // A request or cancel can change an episode's auto-queued label.
        queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaService.method.getTitleSeason,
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
