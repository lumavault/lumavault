import * as React from 'react'
import { CastIcon, SkipForwardIcon } from 'lucide-react'

import { CastButton } from './cast-button'
import { ControlButton } from './control-button'
import { usePlayerShortcuts } from './media-actions'
import type { ProgressReport } from './player'
import { TransportControls } from './player-controls'
import { PlayerBackButton } from './player-message'
import { SeekBar } from './seek-bar'
import { castTarget, useTvPlayback } from './use-cast'
import { useCastProgress } from './use-cast-progress'

function noActivity() {}

// Takes the video's place while the title plays on a TV, and works as the TV's remote. The Cast
// button opens Chrome's dialog, which stops the cast.
export function CastPanel({
  deviceName,
  heading,
  showHeading,
  castKey,
  onReportProgress,
  onPlayNext,
}: {
  deviceName: string
  // What is playing, read out as the page's heading.
  heading: string
  // False when the heading names no title.
  showHeading: boolean
  // Names the title on the TV.
  castKey: string
  onReportProgress: (report: ProgressReport) => void
  // Plays the next episode; unset for a movie and for the last episode.
  onPlayNext: (() => void) | undefined
}) {
  const tv = useTvPlayback(castKey)
  useCastProgress(tv, onReportProgress)
  usePlayerShortcuts(castTarget, noActivity)

  // The TV says when an episode is over, so the next one starts without a timer of this page's,
  // which Chrome slows down in a tab left in the background.
  const onPlayNextRef = React.useRef(onPlayNext)
  onPlayNextRef.current = onPlayNext
  React.useEffect(() => {
    if (tv.ended) {
      onPlayNextRef.current?.()
    }
  }, [tv.ended])

  return (
    <main className="relative flex h-svh w-full flex-col bg-black">
      <h1 className="sr-only">{heading}</h1>
      <div className="flex items-center justify-between p-4">
        <PlayerBackButton />
        <CastButton />
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <CastIcon aria-hidden className="size-12 text-primary" />
        <p role="status" className="text-xl font-semibold text-balance">
          {tv.ended ? 'Finished on' : 'Playing on'} {deviceName}
        </p>
        {showHeading ? (
          <p className="text-base text-pretty text-white/70">{heading}</p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2 px-6 pb-4">
        <SeekBar
          previewUrl={undefined}
          currentTime={tv.currentTime}
          duration={tv.duration}
          bufferedEnd={0}
          onSeek={castTarget.seekTo}
        />
        <div className="flex items-center gap-1">
          <TransportControls
            target={castTarget}
            playing={tv.loaded && !tv.paused}
            volume={tv.volume}
            muted={tv.muted}
            canPlay={tv.loaded}
            canSetVolume={tv.canControlVolume}
          />
          <div className="flex-1" />
          {onPlayNext ? (
            <ControlButton aria-label="Next episode" onClick={onPlayNext}>
              <SkipForwardIcon className="fill-current" />
            </ControlButton>
          ) : null}
        </div>
      </div>
    </main>
  )
}
