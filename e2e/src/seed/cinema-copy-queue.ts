import { setTimeout as sleep } from 'node:timers/promises'
import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CopyKind,
  CopyQueueStep,
  DownloadStep,
  type CopyQueueEntrySchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import pg from 'pg'

import { LOOPBACK_HOSTS } from './constants'
import type { SeedContext } from './context'
import { signInSuperAdmin } from './session'

const GIB = 1024n ** 3n
const REPORT_MS = 1_000
// How long the made-up downloader takes for one encode.
const ENCODE_SECONDS = 60

// Fixed IDs, so a second run takes over the same jobs. The TMDB IDs are far above real ones.
const FILM = {
  id: '5eed0545-0000-4000-8000-000000000001',
  tmdbId: 990_000_101,
  title: 'Seed Copies Film (2021)',
}
const SECOND_FILM = {
  id: '5eed0545-0000-4000-8000-000000000002',
  tmdbId: 990_000_102,
  title: 'Seed Copies Next Film (2018)',
}
const UPGRADE = {
  id: '5eed0545-0000-4000-8000-000000000003',
  tmdbId: 990_000_103,
  title: 'Seed Copies Upgrade (2019)',
  leaseToken: '5eed0545-0000-4000-8000-0000000000aa',
}

const H264 = [CopyKind.H264_1080P, CopyKind.H264_720P, CopyKind.H264_480P]
const HEVC = [CopyKind.HEVC_1080P, CopyKind.HEVC_720P, CopyKind.HEVC_4K]

// What the upgrade did so far, by minutes ago: it waited behind other copies, encoded for half an
// hour, and has been paused behind a new title since.
const UPGRADE_EVENTS: [number, string, object][] = [
  [170, 'claimed', {}],
  [170, 'attempt_started', { candidateIndex: 0 }],
  [170, 'step_changed', { step: DownloadStep.DOWNLOADING }],
  [150, 'step_changed', { step: DownloadStep.CONVERTING }],
  [140, 'step_changed', { step: DownloadStep.WAITING_FOR_COPIES }],
  [70, 'step_changed', { step: DownloadStep.COPYING }],
  [70, 'copy_started', { kind: CopyKind.H264_1080P }],
  [40, 'step_changed', { step: DownloadStep.WAITING_FOR_COPIES }],
]

async function addJobs(databaseUrl: string): Promise<void> {
  const db = new pg.Client({ connectionString: databaseUrl })
  await db.connect()
  try {
    for (const { id, tmdbId, title } of [FILM, SECOND_FILM]) {
      await db.query(
        `insert into cinema.download_jobs
           (id, tmdb_movie_id, display_title, priority, status, candidates)
         values ($1, $2, $3, 'high', 'ready', '[]')
         on conflict (id) do nothing`,
        [id, tmdbId, title],
      )
    }
    // An earlier run's lease has expired, so the job may be queued again or given up by now.
    await db.query(
      `insert into cinema.download_jobs
         (id, tmdb_movie_id, display_title, priority, kind, status, candidates,
          downloader_step, lease_token, lease_expires_at, created_at)
       values ($1, $2, $3, 'low', 'upgrade', 'downloading', $4, 'waiting_for_copies', $5,
               now() + interval '1 minute', now() - interval '3 hours')
       on conflict (id) do update set
         status = excluded.status, attempts = 0, lease_expirations = 0, error = null,
         downloader_step = excluded.downloader_step, lease_token = excluded.lease_token,
         lease_expires_at = excluded.lease_expires_at, created_at = excluded.created_at`,
      [
        UPGRADE.id,
        UPGRADE.tmdbId,
        UPGRADE.title,
        JSON.stringify([
          {
            sourceId: 'seed',
            sourceName: 'Seed',
            streamTitle: 'Seed.Copies.Upgrade.2019.2160p.mkv',
            transport: 'https',
            httpsUrl: 'https://seed.invalid/upgrade.mkv',
            resolutionHeight: 2160,
          },
        ]),
        UPGRADE.leaseToken,
      ],
    )
    // Replaces an earlier run's history.
    await db.query('delete from cinema.download_job_events where job_id = $1', [
      UPGRADE.id,
    ])
    for (const [minutesAgo, kind, details] of UPGRADE_EVENTS) {
      await db.query(
        `insert into cinema.download_job_events (job_id, kind, details, occurred_at)
         values ($1, $2, $3, now() - $4 * interval '1 minute')`,
        [UPGRADE.id, kind, JSON.stringify(details), minutesAgo],
      )
    }
  } finally {
    await db.end()
  }
}

/** The copy queue after this many seconds: the film's two encodes over and over, with the rest waiting. */
function copyQueueAt(
  seconds: number,
): MessageInitShape<typeof CopyQueueEntrySchema>[] {
  const left = ENCODE_SECONDS - (seconds % ENCODE_SECONDS)
  const hevc = Math.floor(seconds / ENCODE_SECONDS) % 2 === 1
  return [
    {
      jobId: FILM.id,
      step: CopyQueueStep.ENCODING,
      kinds: hevc ? HEVC : H264,
      laterKinds: hevc ? [] : HEVC,
      percent: Math.floor((100 * (ENCODE_SECONDS - left)) / ENCODE_SECONDS),
      // As long as a real film takes, a minute for each second here.
      secondsLeft: left * 60,
    },
    { jobId: SECOND_FILM.id, step: CopyQueueStep.WAITING, kinds: H264 },
    {
      jobId: UPGRADE.id,
      step: CopyQueueStep.WAITING,
      kinds: H264,
      laterKinds: HEVC,
      percent: 35,
    },
  ]
}

const DOWNLOADER = {
  vpnCountry: 'Netherlands',
  vpnServer: 'Amsterdam',
  publicIp: '203.0.113.10',
  diskTotalBytes: 500n * GIB,
  diskFreeBytes: 300n * GIB,
  diskUnwrittenBytes: 40n * GIB,
  diskFloorBytes: 10n * GIB,
  slotsInUse: 0,
  slotCount: 6,
  conversionsRunning: 1,
}

/**
 * Stands in for a downloader that makes quality copies: a film being encoded, another waiting, and
 * an upgrade paused behind them. The API forgets a downloader's status after 30 seconds,
 * so this reports every second until Ctrl-C.
 */
export async function cinemaCopyQueue(ctx: SeedContext): Promise<void> {
  if (!LOOPBACK_HOSTS.has(new URL(ctx.databaseUrl).hostname)) {
    throw new Error('this scenario only writes to a Postgres on this machine')
  }
  const { cinemaSources } = await signInSuperAdmin(ctx)
  await addJobs(ctx.databaseUrl)
  ctx.log(`Reporting copy work to ${ctx.portalUrl}. Press Ctrl-C to stop.`)

  for (let seconds = 0; !ctx.signal?.aborted; seconds++) {
    const { cancelled } = await cinemaSources.reportDownloadProgress({
      jobId: UPGRADE.id,
      leaseToken: UPGRADE.leaseToken,
      downloadedBytes: 24n * GIB,
      totalBytes: 24n * GIB,
      step: DownloadStep.WAITING_FOR_COPIES,
      copy: { kind: CopyKind.H264_1080P, percent: 35 },
      downloader: { ...DOWNLOADER, copyQueue: copyQueueAt(seconds) },
    })
    if (cancelled) {
      ctx.log('The upgrade was cancelled, so there is nothing left to report')
      return
    }
    await sleep(REPORT_MS)
  }
}
