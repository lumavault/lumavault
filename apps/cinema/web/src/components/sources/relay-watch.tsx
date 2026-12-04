import * as React from 'react'
import { equals } from '@bufbuild/protobuf'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError, createClient } from '@connectrpc/connect'
import {
  CinemaService,
  type GetPlaybackResponse,
  type PlayableRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  RelayPlaybackState,
  RelayStreamFormat,
  RequestMode,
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
import { detectPlaybackCapabilities } from '#/components/player/capabilities'
import { usePlayNowReport } from '#/components/player/play-now-report'
import {
  Player,
  type PlayerSource,
  type RefreshedPlayback,
} from '#/components/player/player'
import type { NowPlaying } from '#/components/player/player-controls'
import {
  PlayerBackButton,
  PlayerMessage,
  useLeavePlayer,
} from '#/components/player/player-message'
import { toRefreshedPlayback } from '#/components/player/watch-player'
import { RELAY_PLAYBACK_REFRESH_MS } from '#/components/sources/constants'
import { useCachedCatalogResult } from '#/components/sources/discover'
import { MODE_TEXT } from '#/components/sources/request-progress'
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
  const [open, setOpen] = React.useState(false)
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
  // The mode of the job being prepared, so a viewer who joined it sees what is running.
  mode?: RequestMode
  requestId?: string
}

function PreparingScreen({
  step,
  percent,
  mode,
  requestId,
}: PreparingScreenProps) {
  const downloading = step === ViewerStep.DOWNLOADING && percent !== undefined
  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center gap-4 bg-black">
      <PlayerBackButton className="absolute top-4 left-4" />
      <Spinner aria-hidden className="size-10 text-white" />
      <p role="status" className="text-base text-white/90">
        {downloading ? `${STEP_LABEL[step]} ${percent}%` : STEP_LABEL[step]}
      </p>
      {mode ? (
        <p data-testid="relay-mode" className="text-sm text-white/70">
          {MODE_TEXT[mode]}
        </p>
      ) : null}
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

// Waits until a Play now or Wait for quality title can be watched, then plays it, saving progress to its library
// title. Once the download is stored, it moves to the library copy at the same position.
export function RelayWatch({ target }: { target: SourceTarget }) {
  const transport = useTransport()
  const client = createClient(CinemaSourcesService, transport)
  const cinema = createClient(CinemaService, transport)
  const [capabilities] = React.useState(detectPlaybackCapabilities)
  // The relay stops answering once the job is stored, so the library title is kept from its replies.
  const libraryTargetRef = React.useRef<PlayableRef | undefined>(undefined)
  const storedRef = React.useRef(false)
  const [library, setLibrary] = React.useState<GetPlaybackResponse | null>(null)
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
        mode={playback.data.mode}
        requestId={requestId}
      />
    )
  }

  libraryTargetRef.current ??= playback.data.libraryTarget

  const refreshPlayback = async (): Promise<RefreshedPlayback> => {
    if (!storedRef.current) {
      try {
        const response = await client.getRelayPlayback({ target })
        libraryTargetRef.current ??= response.libraryTarget
        const fresh = toPlayerSource(response)
        if (!fresh) {
          throw new Error('relay link not ready')
        }
        return { sources: [fresh], subtitles: response.subtitles }
      } catch (err) {
        if (
          !libraryTargetRef.current ||
          ConnectError.from(err).code !== Code.NotFound
        ) {
          throw err
        }
      }
    }
    const response = await cinema.getPlayback({
      target: libraryTargetRef.current,
      capabilities,
    })
    const fresh = toRefreshedPlayback(response)
    storedRef.current = true
    setLibrary(response)
    return fresh
  }

  const checkFile = async () => {
    const libraryTarget = libraryTargetRef.current
    if (!libraryTarget) {
      return ''
    }
    const { mediaFileId } = await cinema.getPlaybackFile({
      target: libraryTarget,
    })
    // The next link comes from the library once the download is stored.
    storedRef.current ||= mediaFileId !== ''
    return mediaFileId
  }

  return (
    <Player
      relay={!library}
      initialSources={[source]}
      initialSubtitles={playback.data.subtitles}
      originalLanguage={library?.originalLanguage}
      resumePositionMs={0n}
      nowPlaying={nowPlaying}
      timings={library ? undefined : timings}
      onReportProgress={(report) => {
        const libraryTarget = libraryTargetRef.current
        if (libraryTarget) {
          reportProgress({ target: libraryTarget, ...report })
        }
      }}
      onRefreshPlayback={refreshPlayback}
      onCheckFile={checkFile}
      onCheckWaiting={
        library
          ? undefined
          : async () =>
              (await client.getRelayPlayback({ target })).state ===
              RelayPlaybackState.STILL_PREPARING
      }
    />
  )
}
