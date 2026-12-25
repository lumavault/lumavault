import { CastIcon } from 'lucide-react'

import { CastButton } from './cast-button'
import { PlayerBackButton } from './player-message'

// Takes the video's place while the title plays on a TV. The Cast button opens Chrome's dialog,
// which stops the cast.
export function CastPanel({
  deviceName,
  heading,
  showHeading,
}: {
  deviceName: string
  // What is playing, read out as the page's heading.
  heading: string
  // False when the heading names no title.
  showHeading: boolean
}) {
  return (
    <main className="relative flex h-svh w-full flex-col items-center justify-center gap-3 bg-black px-6 text-center">
      <h1 className="sr-only">{heading}</h1>
      <PlayerBackButton className="absolute top-4 left-4" />
      <CastButton className="absolute top-4 right-4" />
      <CastIcon aria-hidden className="size-12 text-primary" />
      <p role="status" className="text-xl font-semibold text-balance">
        Playing on {deviceName}
      </p>
      {showHeading ? (
        <p className="text-base text-pretty text-white/70">{heading}</p>
      ) : null}
    </main>
  )
}
