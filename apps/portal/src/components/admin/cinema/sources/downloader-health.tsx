import type * as React from 'react'
import type { DownloaderStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { StatStrip } from '@lumavault/ui/components/ui/custom/stat-strip'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'

function Value({ main, detail }: { main: string; detail?: string }) {
  return (
    <span className="flex flex-col">
      <span className="truncate">{main}</span>
      {detail ? (
        <span className="truncate text-xs font-normal text-muted-foreground">
          {detail}
        </span>
      ) : null}
    </span>
  )
}

function formatWait(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} s`
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return `${minutes} min`
  }
  const rest = minutes % 60
  return rest === 0
    ? `${minutes / 60} h`
    : `${Math.floor(minutes / 60)} h ${rest} min`
}

function vpnValue(status: DownloaderStatus): React.ReactNode {
  const exit = [status.vpnCountry, status.vpnServer].filter(Boolean).join(' · ')
  if (!exit && !status.publicIp) {
    return '—'
  }
  return <Value main={exit || '—'} detail={status.publicIp || undefined} />
}

/** The downloader's slots, VPN exit, scratch disk, and conversion queue from its last report. */
export function DownloaderHealth({
  downloader,
}: {
  downloader: DownloaderStatus | undefined
}) {
  if (!downloader) {
    return (
      <StatStrip
        items={[
          { label: 'Slots in use', value: '—' },
          { label: 'VPN', value: '—' },
          { label: 'Scratch disk', value: '—' },
          { label: 'Conversions', value: '—' },
        ]}
      />
    )
  }
  const {
    slotsInUse,
    slotCount,
    diskFreeBytes,
    diskTotalBytes,
    diskUnwrittenBytes,
    diskFloorBytes,
    conversionsRunning,
    conversionsWaiting,
    oldestConversionWaitSeconds,
  } = downloader
  return (
    <StatStrip
      items={[
        { label: 'Slots in use', value: `${slotsInUse} of ${slotCount}` },
        { label: 'VPN', value: vpnValue(downloader) },
        {
          label: 'Scratch disk',
          value: (
            <Value
              main={`${formatBytes(diskFreeBytes)} free of ${formatBytes(diskTotalBytes)}`}
              detail={`${formatBytes(diskUnwrittenBytes)} held for running jobs · ${formatBytes(diskFloorBytes)} floor`}
            />
          ),
        },
        {
          label: 'Conversions',
          value: (
            <Value
              main={`${conversionsRunning} running · ${conversionsWaiting} waiting`}
              detail={
                conversionsWaiting > 0
                  ? `Oldest waited ${formatWait(oldestConversionWaitSeconds)}`
                  : undefined
              }
            />
          ),
        },
      ]}
    />
  )
}
