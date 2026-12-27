import * as React from 'react'
import { cn } from '@lumavault/ui/lib/utils'
import { formatClock } from '#/lib/format'

import { useFramePreview } from './use-frame-preview'

interface SeekBarProps {
  // HLS master the frame previews come from; none means no previews.
  previewUrl: string | undefined
  currentTime: number
  duration: number
  bufferedEnd: number
  onSeek: (seconds: number) => void
}

const PREVIEW_WIDTH = 192
const PREVIEW_HEIGHT = 108

function percent(value: number, duration: number) {
  return duration > 0 ? `${Math.min(100, (value / duration) * 100)}%` : '0%'
}

// The scrubber: shows played and buffered time, previews the hovered frame, and seeks on release.
export function SeekBar({
  previewUrl,
  currentTime,
  duration,
  bufferedEnd,
  onSeek,
}: SeekBarProps) {
  const trackRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const { preview, hasFrame } = useFramePreview(previewUrl, canvasRef)
  const [hoverTime, setHoverTime] = React.useState<number | null>(null)
  const [dragTime, setDragTime] = React.useState<number | null>(null)

  const timeAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || duration <= 0) {
      return 0
    }
    const fraction = Math.min(
      1,
      Math.max(0, (clientX - rect.left) / rect.width),
    )
    return fraction * duration
  }

  const hover = (clientX: number) => {
    const time = timeAt(clientX)
    setHoverTime(time)
    preview(time)
    return time
  }

  const shownTime = dragTime ?? currentTime
  const previewTime = dragTime ?? hoverTime

  return (
    <div className="flex items-center gap-4">
      <div
        ref={trackRef}
        role="slider"
        tabIndex={-1}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(shownTime)}
        aria-valuetext={`${formatClock(shownTime)} of ${formatClock(duration)}`}
        className="group/seek relative flex h-5 flex-1 cursor-pointer touch-none items-center"
        onPointerMove={(event) => {
          const time = hover(event.clientX)
          if (dragTime !== null) {
            setDragTime(time)
          }
        }}
        onPointerLeave={() => setHoverTime(null)}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture?.(event.pointerId)
          setDragTime(hover(event.clientX))
        }}
        onPointerUp={(event) => {
          if (dragTime !== null) {
            onSeek(timeAt(event.clientX))
            setDragTime(null)
          }
        }}
        onPointerCancel={() => setDragTime(null)}
      >
        <div className="relative h-1 w-full rounded-full bg-white/25 transition-[height] group-hover/seek:h-1.5">
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-white/40"
            style={{ width: percent(bufferedEnd, duration) }}
          />
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-primary"
            style={{ width: percent(shownTime, duration) }}
          />
          <div
            className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 scale-0 rounded-full bg-primary transition-transform group-hover/seek:scale-100"
            style={{ left: percent(shownTime, duration) }}
          />
        </div>
        <div
          data-testid="seek-preview"
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute bottom-6 flex -translate-x-1/2 flex-col items-center gap-1.5',
            previewTime === null && 'hidden',
          )}
          style={{
            left: `clamp(${PREVIEW_WIDTH / 2}px, ${percent(previewTime ?? 0, duration)}, calc(100% - ${PREVIEW_WIDTH / 2}px))`,
          }}
        >
          {previewUrl ? (
            <canvas
              ref={canvasRef}
              width={PREVIEW_WIDTH}
              height={PREVIEW_HEIGHT}
              className={cn(
                'rounded-md bg-black shadow-lg ring-1 ring-white/20',
                !hasFrame && 'invisible',
              )}
              style={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }}
            />
          ) : null}
          <span className="rounded bg-black/70 px-1.5 py-0.5 text-sm font-medium tabular-nums">
            {formatClock(previewTime ?? 0)}
          </span>
        </div>
      </div>
      <span className="min-w-16 text-right text-sm tabular-nums text-white/90">
        {formatClock(duration - shownTime)}
      </span>
    </div>
  )
}
