import type * as React from 'react'
import { Button, buttonVariants } from '@lumavault/ui/components/ui/button'
import { PlayLink, type PlayTarget } from '#/components/title/play-link'
import {
  useDownload,
  useSetWatched,
} from '#/components/title/use-title-actions'
import { CheckIcon, DownloadIcon, PlayIcon, PlusIcon } from 'lucide-react'

// Real links styled as buttons, so screen readers announce them as navigation.
export const PLAY_BUTTON_CLASS = buttonVariants({
  className: 'h-11 gap-2 px-5 text-sm font-semibold',
})
export const SECONDARY_BUTTON_CLASS = buttonVariants({
  variant: 'secondary',
  className: 'h-11 gap-2 px-5 text-sm font-semibold',
})

export function PlayButton({
  playable,
  children,
}: {
  playable: PlayTarget
  children: React.ReactNode
}) {
  return (
    <PlayLink playable={playable} className={PLAY_BUTTON_CLASS}>
      <PlayIcon className="size-4 fill-current" />
      {children}
    </PlayLink>
  )
}

export function WatchedButton({
  playable,
  watched,
}: {
  playable: PlayTarget
  watched: boolean
}) {
  const { setWatched, isPending } = useSetWatched()
  return (
    <Button
      variant="secondary"
      aria-pressed={watched}
      disabled={isPending}
      onClick={() => setWatched(playable, !watched)}
      className="h-11 gap-2 px-5 text-sm font-semibold"
    >
      {watched ? (
        <CheckIcon className="size-4" />
      ) : (
        <PlusIcon className="size-4" />
      )}
      Watched
    </Button>
  )
}

export function DownloadButton({ playable }: { playable: PlayTarget }) {
  const { download, isPending } = useDownload()
  return (
    <Button
      variant="secondary"
      size="icon-lg"
      aria-label="Download"
      disabled={isPending}
      onClick={() => download(playable)}
      className="size-11"
    >
      <DownloadIcon className="size-4" />
    </Button>
  )
}
