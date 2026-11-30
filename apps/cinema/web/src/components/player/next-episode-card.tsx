import * as React from 'react'
import type { Episode } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { TitleArt } from '#/components/title/title-art'
import { episodeCode } from '#/lib/format'
import { PlayIcon } from 'lucide-react'

import {
  NEXT_EPISODE_COUNTDOWN_SECONDS,
  NEXT_EPISODE_PROMPT_SECONDS,
} from './constants'
import type { MediaState } from './use-media-state'

// Shows the card near the end, counts down while playing, then plays the next episode.
export function useNextEpisodePrompt(
  state: MediaState,
  enabled: boolean,
  onPlayNext: () => void,
) {
  const nearEnd =
    enabled &&
    state.duration > 0 &&
    (state.ended ||
      state.duration - state.currentTime <= NEXT_EPISODE_PROMPT_SECONDS)
  const [dismissed, setDismissed] = React.useState(false)
  const [secondsLeft, setSecondsLeft] = React.useState(
    NEXT_EPISODE_COUNTDOWN_SECONDS,
  )
  const show = nearEnd && !dismissed
  const counting = show && (!state.paused || state.ended)
  const onPlayNextRef = React.useRef(onPlayNext)
  onPlayNextRef.current = onPlayNext

  // Seeking back out of the credits, or reaching the very end, offers the card again.
  React.useEffect(() => {
    if (!nearEnd || state.ended) {
      setDismissed(false)
    }
  }, [nearEnd, state.ended])

  React.useEffect(() => {
    if (!show) {
      setSecondsLeft(NEXT_EPISODE_COUNTDOWN_SECONDS)
    }
  }, [show])

  React.useEffect(() => {
    if (!counting) {
      return
    }
    const interval = window.setInterval(
      () => setSecondsLeft((value) => value - 1),
      1000,
    )
    return () => window.clearInterval(interval)
  }, [counting])

  React.useEffect(() => {
    if (show && secondsLeft <= 0) {
      onPlayNextRef.current()
    }
  }, [show, secondsLeft])

  return { show, secondsLeft, dismiss: () => setDismissed(true) }
}

interface NextEpisodeCardProps {
  episode: Episode
  secondsLeft: number
  onPlay: () => void
  onDismiss: () => void
}

// Offers the next episode near the end and counts down to playing it.
export function NextEpisodeCard({
  episode,
  secondsLeft,
  onPlay,
  onDismiss,
}: NextEpisodeCardProps) {
  return (
    <section
      aria-label="Next episode"
      className="flex w-80 flex-col gap-3 rounded-lg bg-black/80 p-3 shadow-2xl ring-1 ring-white/15 backdrop-blur"
    >
      <TitleArt
        title={episode.title}
        src={episode.stillUrl || undefined}
        aspect="backdrop"
        decorative
      />
      <div className="flex flex-col gap-0.5">
        <span className="text-xs text-white/70">
          Next episode in {secondsLeft}
        </span>
        <span className="truncate text-sm font-semibold">
          {episodeCode(episode.seasonNumber, episode.episodeNumber)}{' '}
          {episode.title}
        </span>
      </div>
      <div className="flex gap-2">
        <Button type="button" size="sm" className="flex-1" onClick={onPlay}>
          <PlayIcon />
          Play now
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="flex-1"
          onClick={onDismiss}
        >
          Watch credits
        </Button>
      </div>
    </section>
  )
}
