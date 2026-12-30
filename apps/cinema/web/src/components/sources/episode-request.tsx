import * as React from 'react'
import { TitleState } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  RequestStatus,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useNavigate } from '@tanstack/react-router'
import { ConfirmCancel } from '#/components/sources/confirm-cancel'
import { MoreMenu } from '#/components/sources/more-menu'
import { useMyActiveRequestId } from '#/components/sources/relay-preparing'
import { RequestControl } from '#/components/sources/request-control'
import {
  episodeTarget,
  useRequestTitle,
  type RequestStatuses,
} from '#/components/sources/use-request-status'
import type { Requestable } from '#/components/sources/use-requestable'
import { pickActionState } from '#/components/title/action-state'
import { NotAvailableLabel } from '#/components/title/not-available'
import { formatCalendarDay, isAfterToday } from '#/lib/format'

// Play now and Request buttons and status for one episode, with statuses
// loaded once for the whole season. titleState, inLibrary and requestable pick its state by the
// title page rules: Request again once evicted, a note when no source has it, and disabled buttons
// when that could not be checked. Left out, the episode is offered as requestable. An auto-queued
// episode on its way can still be made the viewer's own, and offers Cancel. One that has not aired
// shows its date and offers no Play now, and its request offers Cancel while it waits.
export function EpisodeRequest({
  tmdbSeriesId,
  seasonNumber,
  episodeNumber,
  statuses,
  titleState = TitleState.NOT_IN_LIBRARY,
  inLibrary = false,
  requestable = 'yes',
  size = 'sm',
  label = `episode ${episodeNumber}`,
  autoQueued = false,
  airDate = '',
  menuItems,
}: {
  tmdbSeriesId: number
  seasonNumber: number
  episodeNumber: number
  statuses: RequestStatuses
  titleState?: TitleState
  inLibrary?: boolean
  requestable?: Requestable
  size?: 'sm' | 'lg'
  // What the buttons act on for screen readers, such as S1 E2 where the season is not shown.
  label?: string
  autoQueued?: boolean
  // The catalog's air date (YYYY-MM-DD), empty when unknown.
  airDate?: string
  // Items for the episode's menu, such as Mark watched. Left out when there are none.
  menuItems?: React.ReactNode
}) {
  const { request, watch, isPending } = useRequestTitle()
  const navigate = useNavigate()
  const sourceTarget = episodeTarget(tmdbSeriesId, seasonNumber, episodeNumber)
  const target = {
    case: 'episode' as const,
    value: { tmdbSeriesId, seasonNumber, episodeNumber },
  }
  const liveStatus = statuses.statusOf(sourceTarget)
  const progress = statuses.progressOf(sourceTarget)
  // Only an auto-queued or waiting episode offers Cancel here, so only those look up the request.
  const cancellable =
    autoQueued || progress?.step === ViewerStep.WAITING_FOR_RELEASE
  const requestId = useMyActiveRequestId(sourceTarget, cancellable)
  // The request's own date comes first, since TMDB may have moved it since the catalog read.
  const airsOn =
    statuses.airDateOf(sourceTarget) || (isAfterToday(airDate) ? airDate : '')
  // The date also shows at Looking for release, which can already be played.
  const unreleased =
    progress?.step === ViewerStep.WAITING_FOR_RELEASE || isAfterToday(airDate)
  const [confirming, setConfirming] = React.useState(false)
  const action = pickActionState({
    state: titleState,
    inLibrary,
    status: liveStatus,
    requestable,
  })
  if (action === 'notAvailable') {
    return (
      <>
        <NotAvailableLabel />
        {menuItems ? <MoreMenu label={label}>{menuItems}</MoreMenu> : null}
      </>
    )
  }
  // The title call's Requested shows until the live status loads, as on movie pages.
  const status =
    action === 'requested' && !statuses.failed
      ? (liveStatus ?? RequestStatus.REQUESTED)
      : liveStatus

  return (
    <>
      <RequestControl
        size={size}
        status={status}
        kind="series"
        audio={statuses.audioOf(sourceTarget)}
        progress={progress}
        airs={airsOn ? `Airs ${formatCalendarDay(airsOn)}` : undefined}
        disabled={
          isPending || (action !== 'requested' && requestable !== 'yes')
        }
        requestText={action === 'evicted' ? 'Request again' : undefined}
        label={label}
        autoQueued={autoQueued}
        menuItems={menuItems}
        onCancel={
          cancellable && requestId ? () => setConfirming(true) : undefined
        }
        onRequest={(audioLanguage) => request(target, audioLanguage)}
        onWatch={
          unreleased
            ? undefined
            : (audioLanguage) =>
                watch(
                  target,
                  audioLanguage,
                  () =>
                    void navigate({
                      to: '/title/watch/episode/$tmdbSeriesId/$seasonNumber/$episodeNumber',
                      params: {
                        tmdbSeriesId: String(tmdbSeriesId),
                        seasonNumber: String(seasonNumber),
                        episodeNumber: String(episodeNumber),
                      },
                    }),
                )
        }
      />
      {cancellable && requestId ? (
        <ConfirmCancel
          requestId={requestId}
          open={confirming}
          onOpenChange={setConfirming}
        />
      ) : null}
    </>
  )
}
