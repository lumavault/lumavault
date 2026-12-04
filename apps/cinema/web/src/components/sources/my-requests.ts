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
  | { kind: 'movie'; request: MyRequest }
  | SeriesRequestGroup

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
    return stepLabel(only.step, only.percent)
  }
  const active = episodes.filter((ep) => isActiveStep(ep.step)).length
  const ready = episodes.filter((ep) => ep.step === ViewerStep.READY).length
  const unavailable = episodes.filter(
    (ep) => ep.step === ViewerStep.UNAVAILABLE,
  ).length
  if (ready === episodes.length) {
    return 'All ready'
  }
  const parts: string[] = []
  if (active > 0) parts.push(`${active} in progress`)
  if (ready > 0) parts.push(`${ready} ready`)
  if (unavailable > 0) parts.push(`${unavailable} unavailable`)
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
      ]),
    onError: () => toast.error(errorMessage),
  })
  return {
    cancel: (requestId: string, callbacks?: CancelCallbacks) =>
      mutation.mutate({ requestId }, callbacks),
    pendingId: mutation.isPending ? mutation.variables.requestId : undefined,
  }
}
