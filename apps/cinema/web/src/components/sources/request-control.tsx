import * as React from 'react'
import {
  RequestMode,
  RequestStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { DropdownMenuItem } from '@lumavault/ui/components/ui/dropdown-menu'
import {
  AudioLanguageDialog,
  ORIGINAL_AUDIO,
  type AudioChoice,
} from '#/components/sources/audio-language-dialog'
import { MoreMenu } from '#/components/sources/more-menu'
import {
  RequestProgress,
  type JobProgress,
} from '#/components/sources/request-progress'
import type { RelayMode } from '#/components/sources/use-request-status'
import {
  CheckIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react'

const SIZE_CLASS = {
  lg: 'h-11 gap-2 px-5 text-sm font-semibold',
  sm: 'h-9 gap-1.5 px-3 text-sm font-semibold',
} as const

interface RequestControlProps {
  status: RequestStatus | undefined
  // Requests the title to watch once it is in the library.
  onRequest: (audio: AudioChoice) => void
  // Requests the title to watch through the watch page in Play now or Wait for quality. Left out
  // for a season, which only waits.
  onWatch?: (mode: RelayMode, audio: AudioChoice) => void
  // What is running for the title, shown while it is on its way.
  progress?: JobProgress
  // What the buttons act on for screen readers, such as "episode 3".
  label?: string
  disabled?: boolean
  size?: keyof typeof SIZE_CLASS
  // Text of the When ready button, such as Request again for a title whose file was removed.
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

const RELAY_MODES: RelayMode[] = [
  RequestMode.ASAP,
  RequestMode.WAIT_FOR_QUALITY,
]

function WatchButton({
  mode,
  onWatch,
  label,
  disabled,
  primary,
  sizeClass,
}: {
  mode: RelayMode
  onWatch: (mode: RelayMode) => void
  label?: string
  disabled: boolean
  primary: boolean
  sizeClass: string
}) {
  const playNow = mode === RequestMode.ASAP
  const ariaLabel = playNow
    ? `Play ${label} now`
    : `Wait for quality for ${label}`
  return (
    <Button
      variant={primary ? 'default' : 'secondary'}
      disabled={disabled}
      aria-label={label ? ariaLabel : undefined}
      onClick={() => onWatch(mode)}
      className={sizeClass}
    >
      {playNow ? (
        <PlayIcon aria-hidden className="size-4 fill-current" />
      ) : (
        <SparklesIcon aria-hidden className="size-4" />
      )}
      {playNow ? 'Play now' : 'Wait for quality'}
    </Button>
  )
}

function isRelayMode(mode: RequestMode): mode is RelayMode {
  return RELAY_MODES.includes(mode as RelayMode)
}

function isOnItsWay(status: RequestStatus | undefined) {
  return (
    status === RequestStatus.REQUESTED || status === RequestStatus.PREPARING
  )
}

// Play now, Wait for quality, and When ready buttons, which ask for the audio language and then
// turn into the request's status.
export function RequestControl(props: RequestControlProps) {
  const { onRequest, onWatch, label, menuItems } = props
  const queued = Boolean(props.autoQueued) && isOnItsWay(props.status)
  // The mode pressed while the audio language dialog is open.
  const [pending, setPending] = React.useState<RequestMode>()
  return (
    <>
      <RequestButtons
        {...props}
        onRequest={() => setPending(RequestMode.WHEN_READY)}
        onWatch={onWatch ? setPending : undefined}
        onJoin={onWatch ? (mode) => onWatch(mode, ORIGINAL_AUDIO) : undefined}
        onKeep={() => onRequest(ORIGINAL_AUDIO)}
      />
      {menuItems && !queued ? (
        <MoreMenu label={label}>{menuItems}</MoreMenu>
      ) : null}
      <AudioLanguageDialog
        open={pending !== undefined}
        label={label}
        onClose={() => setPending(undefined)}
        onConfirm={(audio) => {
          if (pending !== undefined && isRelayMode(pending)) {
            onWatch?.(pending, audio)
          } else {
            onRequest(audio)
          }
        }}
      />
    </>
  )
}

function RequestButtons({
  status,
  onRequest,
  onWatch,
  progress,
  label,
  onJoin,
  disabled = false,
  size = 'lg',
  requestText = 'When ready',
  onCancel,
  autoQueued = false,
  menuItems,
  onKeep,
}: Omit<RequestControlProps, 'onRequest' | 'onWatch'> & {
  onRequest: () => void
  onWatch?: (mode: RelayMode) => void
  // Opens a job already on its way, which keeps its own audio language.
  onJoin?: (mode: RelayMode) => void
  // Makes an auto-queued request the viewer's own When ready one, keeping the job's language.
  onKeep?: () => void
}) {
  const sizeClass = SIZE_CLASS[size]
  // The first relay mode a title's job gets keeps it, so only that one is left to join.
  const joinMode = RELAY_MODES.find((mode) => mode === progress?.mode)
  const modes = joinMode === undefined ? RELAY_MODES : [joinMode]
  const watchButtons = onWatch ? (
    <>
      {modes.map((mode, index) => (
        <WatchButton
          key={mode}
          mode={mode}
          onWatch={onWatch}
          label={label}
          // Waits for the status, so a title already on its way is never requested twice by mistake.
          disabled={disabled || status === undefined}
          primary={index === 0}
          sizeClass={sizeClass}
        />
      ))}
    </>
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
              <WatchButton
                mode={modes[0]!}
                onWatch={onJoin}
                label={label}
                disabled={disabled}
                primary
                sizeClass={sizeClass}
              />
            ) : null}
            {/* On phones the progress takes its own line, under the button and the menu. */}
            <RequestProgress
              progress={progress}
              className="max-sm:order-last"
            />
            <MoreMenu label={label}>
              {onJoin && modes.length > 1 ? (
                <DropdownMenuItem
                  disabled={disabled}
                  onClick={() => onJoin(RequestMode.WAIT_FOR_QUALITY)}
                >
                  <SparklesIcon />
                  Wait for quality
                </DropdownMenuItem>
              ) : null}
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
              onClick={() => onJoin(joinMode ?? RequestMode.ASAP)}
              className={sizeClass}
            >
              <PlayIcon aria-hidden className="size-4 fill-current" />
              Play
            </Button>
          ) : null}
          <RequestProgress progress={progress} />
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
      return (
        <span
          data-request-status="unavailable"
          className="inline-flex flex-wrap items-center gap-3"
        >
          <span className="text-sm font-medium text-muted-foreground">
            Unavailable
          </span>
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
    default:
      return (
        <span
          data-request-status="not-requested"
          className="inline-flex flex-wrap items-center gap-3"
        >
          {watchButtons}
          <Button
            variant={watchButtons ? 'secondary' : 'default'}
            disabled={disabled || status === undefined}
            aria-label={label ? `Request ${label} when ready` : undefined}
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
