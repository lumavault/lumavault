import * as React from 'react'
import type { TitleLiveStats } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { SpeedGraph } from '@lumavault/ui/components/ui/custom/speed-graph'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { formatSpeed, formatTimeLeft } from '@lumavault/ui/lib/format-speed'
import { cn } from '@lumavault/ui/lib/utils'

export function formatPlaceInLine(place: number): string {
  const tens = place % 100
  const suffix =
    tens >= 11 && tens <= 13
      ? 'th'
      : (['th', 'st', 'nd', 'rd'][place % 10] ?? 'th')
  return `${place}${suffix} in line`
}

// The pieces of the stats line; anything not known is left out.
export function statsParts(
  placeInLine: number | undefined,
  live: TitleLiveStats | undefined,
): string[] {
  if (placeInLine !== undefined) {
    return [formatPlaceInLine(placeInLine)]
  }
  if (!live) {
    return []
  }
  const connections = live.connectedSources
  return [
    formatSpeed(live.bytesPerSecond),
    ...(live.secondsLeft !== undefined
      ? [formatTimeLeft(live.secondsLeft)]
      : []),
    `${connections} ${connections === 1 ? 'connection' : 'connections'}`,
  ]
}

/**
 * Speed, time left, and connection count while a title downloads, or its place in line while
 * queued, with a button that opens the speed graph.
 */
export function DownloadStats({
  placeInLine,
  live,
  className,
  textClassName,
  buttonClassName,
}: {
  placeInLine?: number
  live?: TitleLiveStats
  className?: string
  textClassName?: string
  buttonClassName?: string
}) {
  const [open, setOpen] = React.useState(false)
  const parts = statsParts(placeInLine, live)
  const history = live?.speedHistory
  const hasHistory = (history?.bytesPerSecond.length ?? 0) > 0
  // Close the graph when its data goes away, so it does not pop open again when stats return.
  if (open && (!hasHistory || parts.length === 0)) {
    setOpen(false)
  }
  if (parts.length === 0) {
    return null
  }
  return (
    <span
      data-testid="download-stats"
      className={cn('inline-flex flex-wrap items-center gap-x-2', className)}
    >
      <span className={textClassName}>{parts.join(' · ')}</span>
      {history && hasHistory ? (
        <>
          <Button
            type="button"
            variant="link"
            size="sm"
            className={cn('h-auto px-0', buttonClassName)}
            onClick={() => setOpen(true)}
          >
            Show graph
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>Download speed</DialogTitle>
                <DialogDescription>The last 10 minutes.</DialogDescription>
              </DialogHeader>
              <SpeedGraph points={history.bytesPerSecond} />
            </DialogContent>
          </Dialog>
        </>
      ) : null}
    </span>
  )
}
