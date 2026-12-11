import * as React from 'react'
import type {
  SpeedHistory,
  TitleLiveStats,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@lumavault/ui/components/ui/chart'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { cn } from '@lumavault/ui/lib/utils'
import {
  SPEED_GRAPH_SPAN_SECONDS,
  SPEED_GRAPH_TICK_SECONDS,
  SPEED_HISTORY_STEP_SECONDS,
} from '#/components/sources/constants'
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts'

const GRAPH_TICKS = Array.from(
  { length: SPEED_GRAPH_SPAN_SECONDS / SPEED_GRAPH_TICK_SECONDS + 1 },
  (_, i) => i * SPEED_GRAPH_TICK_SECONDS - SPEED_GRAPH_SPAN_SECONDS,
)

export function formatSpeed(bytesPerSecond: bigint): string {
  return `${formatBytes(bytesPerSecond)}/s`
}

export function formatTimeLeft(seconds: number): string {
  if (seconds < 60) {
    return 'Under 1 min left'
  }
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) {
    return `${minutes} min left`
  }
  const rest = minutes % 60
  return rest === 0
    ? `${minutes / 60} h left`
    : `${Math.floor(minutes / 60)} h ${rest} min left`
}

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

const chartConfig = {
  speed: { label: 'Speed', color: 'var(--chart-2)' },
} satisfies ChartConfig

function SpeedGraph({ history }: { history: SpeedHistory }) {
  const points = history.bytesPerSecond
  const data = points.map((speed, index) => ({
    at: -(points.length - 1 - index) * SPEED_HISTORY_STEP_SECONDS,
    speed: Number(speed),
  }))
  return (
    <ChartContainer
      config={chartConfig}
      className="aspect-auto h-48 w-full"
      data-testid="speed-graph"
    >
      <AreaChart data={data} margin={{ left: 4, right: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="at"
          type="number"
          domain={[-SPEED_GRAPH_SPAN_SECONDS, 0]}
          ticks={GRAPH_TICKS}
          tickFormatter={(at: number) =>
            at === 0 ? 'Now' : `${-at / 60} min ago`
          }
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          width={72}
          tickFormatter={(speed: number) =>
            formatSpeed(BigInt(Math.round(speed)))
          }
          tickLine={false}
          axisLine={false}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              hideLabel
              formatter={(value) =>
                formatSpeed(BigInt(Math.round(Number(value))))
              }
            />
          }
        />
        <Area
          dataKey="speed"
          type="monotone"
          isAnimationActive={false}
          stroke="var(--color-speed)"
          fill="var(--color-speed)"
          fillOpacity={0.25}
        />
      </AreaChart>
    </ChartContainer>
  )
}

/**
 * Speed, time left, and connection count while a title downloads, or its place in line while
 * queued, with a button that opens the speed graph.
 */
export function DownloadStats({
  placeInLine,
  live,
  className,
  buttonClassName,
}: {
  placeInLine?: number
  live?: TitleLiveStats
  className?: string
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
      <span>{parts.join(' · ')}</span>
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
              <SpeedGraph history={history} />
            </DialogContent>
          </Dialog>
        </>
      ) : null}
    </span>
  )
}
