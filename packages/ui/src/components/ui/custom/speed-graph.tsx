import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '#components/ui/chart'
import { formatSpeed } from '#lib/format-speed'
import { cn } from '#lib/utils'
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts'

// Seconds between speed history points, the span the graph always shows, and its ticks.
const SPEED_HISTORY_STEP_SECONDS = 5
const SPEED_GRAPH_SPAN_SECONDS = 600
const SPEED_GRAPH_TICK_SECONDS = 120

const GRAPH_TICKS = Array.from(
  { length: SPEED_GRAPH_SPAN_SECONDS / SPEED_GRAPH_TICK_SECONDS + 1 },
  (_, i) => i * SPEED_GRAPH_TICK_SECONDS - SPEED_GRAPH_SPAN_SECONDS,
)

const chartConfig = {
  speed: { label: 'Speed', color: 'var(--chart-2)' },
} satisfies ChartConfig

interface SpeedGraphProps {
  /** Average speed per 5 seconds, oldest first, as SpeedHistory carries it. */
  points: readonly bigint[]
  className?: string
}

/** A download's speed over the last 10 minutes, with the newest point at Now. */
function SpeedGraph({ points, className }: SpeedGraphProps) {
  const data = points.map((speed, index) => ({
    at: -(points.length - 1 - index) * SPEED_HISTORY_STEP_SECONDS,
    speed: Number(speed),
  }))
  return (
    <ChartContainer
      config={chartConfig}
      className={cn('aspect-auto h-48 w-full', className)}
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

export { SpeedGraph }
export type { SpeedGraphProps }
