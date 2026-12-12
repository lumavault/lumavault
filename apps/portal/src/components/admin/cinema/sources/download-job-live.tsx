import type { LiveDownloadJob } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { SpeedGraph } from '@lumavault/ui/components/ui/custom/speed-graph'
import { StatStrip } from '@lumavault/ui/components/ui/custom/stat-strip'
import { formatSpeed, formatTimeLeft } from '@lumavault/ui/lib/format-speed'

/** A running job's speed, time left, swarm, and speed graph, updated each second. */
export function DownloadJobLive({
  live,
}: {
  live: LiveDownloadJob | undefined
}) {
  const stats = live?.stats
  if (!stats) {
    return (
      <p className="text-sm text-muted-foreground">
        Live stats start once the download picks a copy.
      </p>
    )
  }
  const swarm = stats.swarm
  const points = live.speedHistory?.bytesPerSecond ?? []
  return (
    <div className="flex flex-col gap-3">
      <StatStrip
        items={[
          { label: 'Speed', value: formatSpeed(stats.bytesPerSecond) },
          {
            label: 'Average speed',
            value: formatSpeed(stats.averageBytesPerSecond),
          },
          {
            label: 'Time left',
            value:
              stats.secondsLeft === undefined
                ? '—'
                : formatTimeLeft(stats.secondsLeft),
          },
        ]}
      />
      {swarm ? (
        <StatStrip
          items={[
            { label: 'Seeders', value: swarm.connectedSeeders },
            {
              label: 'Peers',
              value: `${swarm.activePeers} active of ${swarm.knownPeers}`,
            },
            {
              label: 'Pieces',
              value: `${swarm.piecesDone} of ${swarm.piecesTotal}`,
            },
          ]}
          note={
            swarm.peersShared
              ? 'Other jobs fetch from this torrent too, so they show the same peers.'
              : undefined
          }
        />
      ) : null}
      {points.length > 0 ? <SpeedGraph points={points} /> : null}
    </div>
  )
}
