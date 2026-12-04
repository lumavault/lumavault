import { useState } from 'react'
import { equals } from '@bufbuild/protobuf'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError, createClient } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  RelayPlaybackState,
  RelayStreamFormat,
  SourceTargetSchema,
  ViewerStep,
  type GetRelayPlaybackResponse,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { Spinner } from '@lumavault/ui/components/ui/spinner'
import {
  createConnectQueryKey,
  useMutation,
  useQuery,
  useQueryClient,
  useTransport,
} from '@lumavault/ui/rpc'
import { usePlayNowReport } from '#/components/player/play-now-report'
import { Player, type PlayerSource } from '#/components/player/player'
import type { NowPlaying } from '#/components/player/player-controls'
import {
  PlayerBackButton,
  PlayerMessage,
  useLeavePlayer,
} from '#/components/player/player-message'
import { RELAY_PLAYBACK_REFRESH_MS } from '#/components/sources/constants'
import { useCachedCatalogResult } from '#/components/sources/discover'
import { episodeCode } from '#/lib/format'
import { toast } from 'sonner'

function toPlayerSource(
  response: GetRelayPlaybackResponse,
): PlayerSource | undefined {
  const stream = response.stream
  if (response.state !== RelayPlaybackState.READY || !stream) {
    return undefined
  }
  return {
    url: stream.url,
    expiresAt: stream.expiresAt ? timestampDate(stream.expiresAt) : undefined,
    format: stream.format === RelayStreamFormat.HLS ? 'hls' : 'file',
  }
}

// Title from the cached Discover search, when the viewer came from there.
function useNowPlaying(target: SourceTarget): NowPlaying | undefined {
  const { case: kind, value } = target.target
  const result = useCachedCatalogResult(
    kind === 'episode' ? 'series' : 'movie',
    kind === 'episode' ? value.tmdbSeriesId : (value ?? Number.NaN),
  )
  if (!result) {
    return undefined
  }
  return kind === 'episode'
    ? {
        title: result.title,
        detail: episodeCode(value.seasonNumber, value.episodeNumber),
      }
    : { title: result.title }
}

// The only words a viewer sees for the step a Play now title is at.
const STEP_LABEL: Record<ViewerStep, string> = {
  [ViewerStep.UNSPECIFIED]: 'Preparing',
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

// The viewer's own active request for this title, which Cancel withdraws. Undefined when
// someone else asked for it, so there is nothing of theirs to take back.
function useMyActiveRequestId(target: SourceTarget): string | undefined {
  const requests = useQuery(CinemaSourcesService.method.listMyRequests, {})
  return requests.data?.requests.find(
    (request) =>
      request.target &&
      equals(SourceTargetSchema, request.target, target) &&
      request.step !== ViewerStep.READY &&
      request.step !== ViewerStep.UNAVAILABLE,
  )?.id
}

// Withdraws the viewer's request after they confirm, then leaves the player.
function CancelRequestButton({ requestId }: { requestId: string }) {
  const [open, setOpen] = useState(false)
  const leave = useLeavePlayer()
  const queryClient = useQueryClient()
  const cancel = useMutation(CinemaSourcesService.method.cancelMyRequest, {
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaSourcesService.method.listMyRequests,
            cardinality: 'finite',
          }),
        }),
        queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaSourcesService.method.getRequestStatuses,
            cardinality: 'finite',
          }),
        }),
      ])
      setOpen(false)
      leave()
    },
    onError: () => toast.error("Couldn't cancel this request."),
  })
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="text-white/80 hover:bg-white/10 hover:text-white"
        onClick={() => setOpen(true)}
      >
        Cancel
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Cancel this request?"
        description="You can request it again from Discover."
        confirmLabel="Cancel request"
        cancelLabel="Keep waiting"
        confirmVariant="destructive"
        isPending={cancel.isPending}
        onConfirm={() => cancel.mutate({ requestId })}
      />
    </>
  )
}

interface PreparingScreenProps {
  step: ViewerStep
  percent?: number
  requestId?: string
}

function PreparingScreen({ step, percent, requestId }: PreparingScreenProps) {
  const downloading = step === ViewerStep.DOWNLOADING && percent !== undefined
  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center gap-4 bg-black">
      <PlayerBackButton className="absolute top-4 left-4" />
      <Spinner aria-hidden className="size-10 text-white" />
      <p role="status" className="text-base text-white/90">
        {downloading ? `${STEP_LABEL[step]} ${percent}%` : STEP_LABEL[step]}
      </p>
      {downloading ? (
        <Progress
          value={percent}
          aria-label="Downloaded"
          className="w-56 [&_[data-slot=progress-indicator]]:bg-white [&_[data-slot=progress-track]]:bg-white/20"
        />
      ) : null}
      {requestId ? <CancelRequestButton requestId={requestId} /> : null}
    </main>
  )
}

// Waits until a Play now title can be watched, then plays it, saving progress to its library title.
export function RelayWatch({ target }: { target: SourceTarget }) {
  const transport = useTransport()
  const client = createClient(CinemaSourcesService, transport)
  const nowPlaying = useNowPlaying(target)
  const timings = usePlayNowReport(target)
  const requestId = useMyActiveRequestId(target)
  const playback = useQuery(
    CinemaSourcesService.method.getRelayPlayback,
    { target },
    {
      // Once a link arrives it stays put; the player asks for fresh ones itself.
      staleTime: Infinity,
      gcTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchInterval: (query) =>
        query.state.data && !toPlayerSource(query.state.data)
          ? RELAY_PLAYBACK_REFRESH_MS
          : false,
    },
  )
  const { mutate: reportProgress } = useMutation(
    CinemaService.method.reportProgress,
  )

  if (playback.isPending) {
    return (
      <PreparingScreen step={ViewerStep.UNSPECIFIED} requestId={requestId} />
    )
  }
  if (!playback.data) {
    if (ConnectError.from(playback.error).code === Code.NotFound) {
      return (
        <PlayerMessage
          title="This title isn't ready to play."
          description="Request it again from Discover to watch it."
        />
      )
    }
    return (
      <PlayerMessage
        title="Something went wrong playing this title."
        onRetry={() => void playback.refetch()}
      />
    )
  }

  const source = toPlayerSource(playback.data)
  if (!source) {
    return (
      <PreparingScreen
        step={playback.data.step}
        percent={playback.data.percent}
        requestId={requestId}
      />
    )
  }

  const libraryTarget = playback.data.libraryTarget
  return (
    <Player
      relay
      initialSources={[source]}
      initialSubtitles={playback.data.subtitles}
      resumePositionMs={0n}
      nowPlaying={nowPlaying}
      timings={timings}
      onReportProgress={(report) => {
        if (libraryTarget) {
          reportProgress({ target: libraryTarget, ...report })
        }
      }}
      onRefreshPlayback={async () => {
        const response = await client.getRelayPlayback({ target })
        const fresh = toPlayerSource(response)
        if (!fresh) {
          throw new Error('relay link not ready')
        }
        return { sources: [fresh], subtitles: response.subtitles }
      }}
      onCheckWaiting={async () =>
        (await client.getRelayPlayback({ target })).state ===
        RelayPlaybackState.STILL_PREPARING
      }
    />
  )
}
