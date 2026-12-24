import * as React from 'react'
import {
  RequestStatus,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { DropdownMenuItem } from '@lumavault/ui/components/ui/dropdown-menu'
import {
  useAudioQuestion,
  type AudioTitleKind,
  type TitleAudio,
} from '#/components/sources/audio-language-dialog'
import { MoreMenu } from '#/components/sources/more-menu'
import { cancelledLabel } from '#/components/sources/my-requests'
import {
  RequestProgress,
  type JobProgress,
} from '#/components/sources/request-progress'
import {
  CheckIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  XIcon,
} from 'lucide-react'

const SIZE_CLASS = {
  lg: 'h-11 gap-2 px-5 text-sm font-semibold',
  sm: 'h-9 gap-1.5 px-3 text-sm font-semibold',
} as const

interface RequestControlProps {
  status: RequestStatus | undefined
  kind: AudioTitleKind
  // The title's audio languages, which decide whether its request asks for one.
  audio: TitleAudio | undefined
  // Requests the title to watch once it is in the library. audioLanguage is the main audio to
  // save for the title, empty to leave it as it is.
  onRequest: (audioLanguage: string) => void
  // Requests the title in Play now, to watch through the watch page. Left out for a season,
  // which only downloads.
  onWatch?: (audioLanguage: string) => void
  // What is running for the title, shown while it is on its way. Once cancelled, it names who
  // cancelled it.
  progress?: JobProgress
  // When an episode that is not out yet airs, such as "Airs Dec 24". It takes the progress's
  // place while the request waits for release.
  airs?: string
  // What the buttons act on for screen readers, such as "episode 3".
  label?: string
  disabled?: boolean
  size?: keyof typeof SIZE_CLASS
  // Text of the Request button, such as Request again for a title whose file was removed.
  requestText?: string
  // Withdraws the viewer's own request while it is on its way. Left out when there is none.
  onCancel?: () => void
  // The viewer's request was queued for them automatically, so while it is on its way they can
  // still make it their own, joining the job as it is. All but the first way sit in a menu.
  autoQueued?: boolean
  // Items for the title's menu, such as Mark watched. They join the auto-queued menu, so there is
  // never more than one.
  menuItems?: React.ReactNode
}

function PlayNowButton({
  onWatch,
  label,
  disabled,
  sizeClass,
}: {
  onWatch: () => void
  label?: string
  disabled: boolean
  sizeClass: string
}) {
  return (
    <Button
      variant="default"
      disabled={disabled}
      aria-label={label ? `Play ${label} now` : undefined}
      onClick={onWatch}
      className={sizeClass}
    >
      <PlayIcon aria-hidden className="size-4 fill-current" />
      Play now
    </Button>
  )
}

// The viewer's request is still coming: requested, or being prepared to play.
export function isOnItsWay(status: RequestStatus | undefined) {
  return (
    status === RequestStatus.REQUESTED || status === RequestStatus.PREPARING
  )
}

// Play now and Request buttons, which ask for the main audio the first time a title is requested
// and then turn into the request's status.
export function RequestControl(props: RequestControlProps) {
  const { kind, audio, onRequest, onWatch, label, menuItems } = props
  const queued = Boolean(props.autoQueued) && isOnItsWay(props.status)
  const { ask, dialog } = useAudioQuestion(kind, audio)
  return (
    <>
      <RequestButtons
        {...props}
        onRequest={() => ask(onRequest)}
        onWatch={onWatch ? () => ask(onWatch) : undefined}
        onJoin={onWatch ? () => onWatch('') : undefined}
        onKeep={() => onRequest('')}
      />
      {menuItems && !queued ? (
        <MoreMenu label={label}>{menuItems}</MoreMenu>
      ) : null}
      {dialog}
    </>
  )
}

function RequestButtons({
  status,
  onRequest,
  onWatch,
  progress,
  airs,
  label,
  onJoin,
  disabled = false,
  size = 'lg',
  requestText = 'Request',
  onCancel,
  autoQueued = false,
  menuItems,
  onKeep,
}: Omit<RequestControlProps, 'kind' | 'audio' | 'onRequest' | 'onWatch'> & {
  onRequest: () => void
  onWatch?: () => void
  // Opens a job already on its way, which keeps its own audio language.
  onJoin?: () => void
  // Makes an auto-queued request the viewer's own, keeping the job's language.
  onKeep?: () => void
}) {
  const sizeClass = SIZE_CLASS[size]
  const watchButtons = onWatch ? (
    <PlayNowButton
      onWatch={onWatch}
      label={label}
      // Waits for the status, so a title already on its way is never requested twice by mistake.
      disabled={disabled || status === undefined}
      sizeClass={sizeClass}
    />
  ) : null
  const cancelButton = onCancel ? (
    <Button
      variant="secondary"
      aria-label={label ? `Cancel ${label}` : undefined}
      onClick={onCancel}
      className={sizeClass}
    >
      <XIcon aria-hidden className="size-4" />
      Cancel
    </Button>
  ) : null
  const airsLabel = airs ? (
    <span className="text-sm font-medium text-muted-foreground">{airs}</span>
  ) : null
  // Unknown progress counts as waiting, so no bar flashes while the statuses load.
  const waiting =
    Boolean(airs) &&
    (!progress || progress.step === ViewerStep.WAITING_FOR_RELEASE)

  switch (status) {
    case RequestStatus.REQUESTED:
    case RequestStatus.PREPARING: {
      const preparing = status === RequestStatus.PREPARING
      if (autoQueued) {
        return (
          <span
            data-request-status="auto-queued"
            className="inline-flex flex-wrap items-center gap-3"
          >
            {onJoin ? (
              <PlayNowButton
                onWatch={onJoin}
                label={label}
                disabled={disabled}
                sizeClass={sizeClass}
              />
            ) : null}
            {airsLabel}
            {/* On phones the progress takes its own line, under the button and the menu. */}
            {waiting ? null : (
              <RequestProgress
                progress={progress}
                className="max-sm:order-last"
              />
            )}
            <MoreMenu label={label}>
              <DropdownMenuItem disabled={disabled} onClick={onKeep}>
                <PlusIcon />
                {requestText}
              </DropdownMenuItem>
              {onCancel ? (
                <DropdownMenuItem onClick={onCancel}>
                  <XIcon />
                  Cancel
                </DropdownMenuItem>
              ) : null}
              {menuItems}
            </MoreMenu>
          </span>
        )
      }
      return (
        <span
          data-request-status={preparing ? 'preparing' : 'requested'}
          className="inline-flex flex-wrap items-center gap-3"
        >
          {onJoin ? (
            <Button
              variant="default"
              disabled={disabled}
              aria-label={label ? `Play ${label}` : undefined}
              onClick={onJoin}
              className={sizeClass}
            >
              <PlayIcon aria-hidden className="size-4 fill-current" />
              Play
            </Button>
          ) : null}
          {airsLabel}
          {waiting ? null : <RequestProgress progress={progress} />}
          {cancelButton}
        </span>
      )
    }
    case RequestStatus.READY:
      return (
        <span
          data-request-status="ready"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground"
        >
          <CheckIcon aria-hidden className="size-4 text-primary" />
          Ready
        </span>
      )
    case RequestStatus.UNAVAILABLE:
    case RequestStatus.CANCELLED: {
      const cancelled = status === RequestStatus.CANCELLED
      return (
        <span
          data-request-status={cancelled ? 'cancelled' : 'unavailable'}
          className="inline-flex flex-wrap items-center gap-3"
        >
          <span className="text-sm font-medium text-muted-foreground">
            {cancelled ? cancelledLabel(progress?.cancelledBy) : 'Unavailable'}
          </span>
          {airsLabel}
          {watchButtons}
          <Button
            variant="secondary"
            disabled={disabled}
            aria-label={label ? `Request ${label} again` : undefined}
            onClick={onRequest}
            className={sizeClass}
          >
            <RotateCcwIcon aria-hidden className="size-4" />
            Request again
          </Button>
        </span>
      )
    }
    default:
      return (
        <span
          data-request-status="not-requested"
          className="inline-flex flex-wrap items-center gap-3"
        >
          {airsLabel}
          {watchButtons}
          <Button
            variant={watchButtons ? 'secondary' : 'default'}
            disabled={disabled || status === undefined}
            aria-label={label ? `Request ${label}` : undefined}
            onClick={onRequest}
            className={sizeClass}
          >
            <PlusIcon aria-hidden className="size-4" />
            {requestText}
          </Button>
        </span>
      )
  }
}
