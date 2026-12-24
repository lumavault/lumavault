import * as React from 'react'
import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  RequestMode,
  RequestStatus,
  RequestTargetSchema,
  SourceTargetSchema,
  ViewerStep,
  type SourceTarget,
  type TitleRequestStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  createConnectQueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from '@lumavault/ui/rpc'
import type { TitleAudio } from '#/components/sources/audio-language-dialog'
import { REQUEST_STATUS_REFRESH_MS } from '#/components/sources/constants'
import { isActiveStep } from '#/components/sources/my-requests'
import type { JobProgress } from '#/components/sources/request-progress'
import {
  targetKey,
  useRequestStats,
} from '#/components/sources/use-request-stats'
import { toast } from 'sonner'

export function movieTarget(tmdbMovieId: number): SourceTarget {
  return create(SourceTargetSchema, {
    target: { case: 'tmdbMovieId', value: tmdbMovieId },
  })
}

export function episodeTarget(
  tmdbSeriesId: number,
  seasonNumber: number,
  episodeNumber: number,
): SourceTarget {
  return create(SourceTargetSchema, {
    target: {
      case: 'episode',
      value: { tmdbSeriesId, seasonNumber, episodeNumber },
    },
  })
}

function isActive(status: RequestStatus): boolean {
  return (
    status === RequestStatus.REQUESTED || status === RequestStatus.PREPARING
  )
}

export interface RequestStatuses {
  // Undefined while the first answer loads or after it failed.
  statusOf: (target: SourceTarget) => RequestStatus | undefined
  // The mode, step, percent, and live stats of the title's job, undefined when none is known.
  progressOf: (target: SourceTarget) => JobProgress | undefined
  // The air date (YYYY-MM-DD) the viewer's request waits for, empty unless it waits for release.
  airDateOf: (target: SourceTarget) => string
  // The title's audio languages, undefined until its status loads.
  audioOf: (target: SourceTarget) => TitleAudio | undefined
  anyReady: boolean
  // True once loading the statuses failed, so statusOf stays undefined.
  failed: boolean
}

function anyActive(titles: TitleRequestStatus[] | undefined): boolean {
  return titles?.some((title) => isActive(title.status)) ?? false
}

/**
 * Loads the status of each target. While any of them is on its way, one live stats stream
 * covers them all, and polling takes over only while that stream is down.
 */
export function useRequestStatuses(targets: SourceTarget[]): RequestStatuses {
  // Set below once the stream hook has run; the interval callback reads it after render.
  let streaming = false
  const query = useQuery(
    CinemaSourcesService.method.getRequestStatuses,
    { targets },
    {
      enabled: targets.length > 0,
      refetchInterval: (current) =>
        !streaming && anyActive(current.state.data?.titles)
          ? REQUEST_STATUS_REFRESH_MS
          : false,
    },
  )
  const stats = useRequestStats(targets, anyActive(query.data?.titles))
  streaming = stats.connected

  const byKey = new Map<string, TitleRequestStatus>(
    (query.data?.titles ?? []).map((title) => [targetKey(title.target), title]),
  )
  // The stream carries steps but not statuses, so a title it shows finished, or no longer
  // requested (withdrawn elsewhere), reloads the statuses.
  const settled = [...byKey.values()]
    .filter((title) => {
      const step = title.target && stats.statsOf(title.target)?.step
      return (
        isActive(title.status) &&
        step !== undefined &&
        (step === ViewerStep.UNSPECIFIED || !isActiveStep(step))
      )
    })
    .map((title) => targetKey(title.target))
    .join(',')
  const { refetch } = query
  React.useEffect(() => {
    if (settled) {
      void refetch()
    }
  }, [settled, refetch])

  return {
    // The server reports only the caller's requests, including a next episode queued for them.
    statusOf: (target) =>
      query.data
        ? (byKey.get(targetKey(target))?.status ?? RequestStatus.NOT_REQUESTED)
        : undefined,
    progressOf: (target) => {
      const status = byKey.get(targetKey(target))
      if (!status) {
        return undefined
      }
      const live = isActive(status.status) ? stats.statsOf(target) : undefined
      if (!live || live.step === ViewerStep.UNSPECIFIED) {
        return status
      }
      return {
        mode: status.mode,
        step: live.step,
        percent: live.percent,
        placeInLine: live.placeInLine,
        live: live.live,
      }
    },
    airDateOf: (target) => byKey.get(targetKey(target))?.airDate ?? '',
    audioOf: (target) => byKey.get(targetKey(target)),
    anyReady: [...byKey.values()].some(
      (title) => title.status === RequestStatus.READY,
    ),
    failed: query.isError,
  }
}

// Reloads the cached searches and title calls, so a title that reached the library shows as a
// library card and its title page moves to the library page. Search results reload only when shown
// again, so one answer never fans out one TMDB call per query typed.
function useRefreshTitleReads(): () => Promise<unknown> {
  const queryClient = useQueryClient()
  return React.useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaService.method.searchTitles,
            cardinality: 'finite',
          }),
        }),
        queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaService.method.getTitle,
            cardinality: 'finite',
          }),
        }),
      ]),
    [queryClient],
  )
}

type RequestTargetInit = NonNullable<
  MessageInitShape<typeof RequestTargetSchema>['target']
>

// Requests a movie, an episode, or a season, then reloads the statuses on the page. A request's
// audioLanguage is the main audio to save for the title, empty to leave it as it is.
export function useRequestTitle() {
  const queryClient = useQueryClient()
  const refreshTitleReads = useRefreshTitleReads()
  const mutation = useMutation(CinemaSourcesService.method.requestTitle, {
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
    onError: (error) => {
      const { code } = ConnectError.from(error)
      // The title reached the library meanwhile, so reload it to open its library page.
      if (code === Code.AlreadyExists) {
        void refreshTitleReads()
        return
      }
      toast.error(
        code === Code.ResourceExhausted
          ? 'Cinema is full right now. Try again later.'
          : "Couldn't request this title.",
      )
    },
  })

  return {
    // Runs onRequested once the request is in, such as dismissing the request it replaces.
    request: (
      target: RequestTargetInit,
      audioLanguage: string,
      onRequested?: () => void,
    ) =>
      mutation.mutate(
        { target: { target }, mode: RequestMode.WHEN_READY, audioLanguage },
        { onSuccess: onRequested },
      ),
    // Asks for Play now, then runs onRequested, such as opening the watch page.
    watch: (
      target: RequestTargetInit,
      audioLanguage: string,
      onRequested: () => void,
    ) =>
      mutation.mutate(
        { target: { target }, mode: RequestMode.ASAP, audioLanguage },
        { onSuccess: onRequested },
      ),
    isPending: mutation.isPending,
  }
}

// Once something on the page is Ready, its title is in the library: reload every Cinema read,
// searches and title pages included, so a title that was not available can be played again.
export function useRefreshWhenReady(anyReady: boolean) {
  const queryClient = useQueryClient()
  React.useEffect(() => {
    if (anyReady) {
      void queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaService,
          cardinality: undefined,
        }),
      })
    }
  }, [anyReady, queryClient])
}

// Reloads the title call, the series season reads, and the availability check after any of them
// could not reach TMDB or the sources.
export function useRetryCheck() {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaService.method.getTitle,
          cardinality: 'finite',
        }),
      }),
      queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaService.method.getTitleSeason,
          cardinality: 'finite',
        }),
      }),
      queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaSourcesService.method.checkRequestable,
          cardinality: 'finite',
        }),
      }),
    ])
}
