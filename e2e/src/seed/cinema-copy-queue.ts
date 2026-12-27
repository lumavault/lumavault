import { setTimeout as sleep } from 'node:timers/promises'
import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CopyKind,
  CopyQueueStep,
  DownloadStep,
  SavingPhase,
  type CopyQueueEntrySchema,
  type CopyQueueFileSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import pg from 'pg'

import { LOOPBACK_HOSTS } from './constants'
import type { SeedContext } from './context'
import { signInSuperAdmin } from './session'

const GIB = 1024n ** 3n
const REPORT_MS = 1_000
// How long the made-up downloader takes for one encode.
const ENCODE_SECONDS = 60
// How much it hashes and uploads a second.
const SAVE_SPEED = {
  [SavingPhase.HASHING]: 2n * GIB,
  [SavingPhase.UPLOADING]: GIB / 2n,
}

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
  step: 'waiting_for_copies',
}
const SAVING_FILM = {
  id: '5eed0545-0000-4000-8000-000000000004',
  tmdbId: 990_000_104,
  title: 'Seed Copies Saving Film (2020)',
}
const SAVING_UPGRADE = {
  id: '5eed0545-0000-4000-8000-000000000005',
  tmdbId: 990_000_105,
  title: 'Seed Copies Saving Upgrade (2017)',
  leaseToken: '5eed0545-0000-4000-8000-0000000000bb',
  step: 'saving',
}
const SECOND_RUN_UPGRADE = {
  id: '5eed0545-0000-4000-8000-000000000006',
  tmdbId: 990_000_106,
  title: 'Seed Copies Second Run Upgrade (2016)',
  leaseToken: '5eed0545-0000-4000-8000-0000000000cc',
  step: 'copying',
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
    for (const { id, tmdbId, title } of [FILM, SECOND_FILM, SAVING_FILM]) {
      await db.query(
        `insert into cinema.download_jobs
           (id, tmdb_movie_id, display_title, priority, status, candidates)
         values ($1, $2, $3, 'high', 'ready', '[]')
         on conflict (id) do nothing`,
        [id, tmdbId, title],
      )
    }
    // An earlier run's lease has expired, so the job may be queued again or given up by now.
    for (const upgrade of [UPGRADE, SECOND_RUN_UPGRADE, SAVING_UPGRADE]) {
      await db.query(
        `insert into cinema.download_jobs
           (id, tmdb_movie_id, display_title, priority, kind, status, candidates,
            downloader_step, lease_token, lease_expires_at, created_at)
         values ($1, $2, $3, 'low', 'upgrade', 'downloading', $4, $5, $6,
                 now() + interval '1 minute', now() - interval '3 hours')
         on conflict (id) do update set
           status = excluded.status, attempts = 0, lease_expirations = 0, error = null,
           downloader_step = excluded.downloader_step, lease_token = excluded.lease_token,
           lease_expires_at = excluded.lease_expires_at, created_at = excluded.created_at`,
        [
          upgrade.id,
          upgrade.tmdbId,
          upgrade.title,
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
          upgrade.step,
          upgrade.leaseToken,
        ],
      )
    }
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

type CopyFile = MessageInitShape<typeof CopyQueueFileSchema>

const waiting = (kinds: CopyKind[]): CopyFile[] =>
  kinds.map((kind) => ({ kind }))
const making = (
  kinds: CopyKind[],
  percent: number,
  secondsLeft?: number,
): CopyFile[] =>
  kinds.map((kind) => ({
    kind,
    state: { case: 'encoding', value: { percent, secondsLeft } },
  }))
const made = (kinds: CopyKind[]): CopyFile[] =>
  kinds.map((kind) => ({ kind, state: { case: 'made', value: {} } }))
const stored = (kinds: CopyKind[]): CopyFile[] =>
  kinds.map((kind) => ({ kind, state: { case: 'storedInMs', value: 95_000 } }))

type SavingPass = SavingPhase.HASHING | SavingPhase.UPLOADING

// What each saving title stores, and its passes in the order the downloader makes them: a new title
// saves one copy after the other, and an upgrade hashes every file before it uploads any.
const FILM_FILES = [
  { kind: CopyKind.H264_1080P, bytes: 8n * GIB },
  { kind: CopyKind.H264_720P, bytes: 4n * GIB },
  { kind: CopyKind.H264_480P, bytes: 2n * GIB },
]
const FILM_PASSES = FILM_FILES.flatMap((_, file) => [
  { file, phase: SavingPhase.HASHING as const },
  { file, phase: SavingPhase.UPLOADING as const },
])
const UPGRADE_FILES = [
  // The original, with its audio.
  { kind: CopyKind.UNSPECIFIED, bytes: 16n * GIB },
  { kind: CopyKind.H264_1080P, bytes: 6n * GIB },
  { kind: CopyKind.H264_720P, bytes: 2n * GIB },
]
const UPGRADE_PASSES = (
  [SavingPhase.HASHING, SavingPhase.UPLOADING] as const
).flatMap((phase) => UPGRADE_FILES.map((_, file) => ({ file, phase })))

/** A save's files after this many seconds, over and over. */
function savingFilesAt(
  seconds: number,
  files: { kind: CopyKind; bytes: bigint }[],
  passes: { file: number; phase: SavingPass }[],
): CopyFile[] {
  const lengths = passes.map(({ file, phase }) =>
    Number(files[file]!.bytes / SAVE_SPEED[phase]),
  )
  let left = seconds % lengths.reduce((sum, length) => sum + length, 0)
  const now = lengths.findIndex((length) => {
    if (left < length) return true
    left -= length
    return false
  })
  return files.map(({ kind, bytes }, file) => {
    if (passes[now]!.file === file) {
      const { phase } = passes[now]!
      return {
        kind,
        state: {
          case: 'saving',
          value: {
            phase,
            doneBytes: BigInt(left) * SAVE_SPEED[phase],
            totalBytes: bytes,
            bytesPerSecond: SAVE_SPEED[phase],
            secondsLeft: lengths[now]! - left,
          },
        },
      }
    }
    if (passes.some((pass, i) => i > now && pass.file === file)) {
      return kind === CopyKind.UNSPECIFIED ? { kind } : made([kind])[0]!
    }
    const took = lengths.reduce(
      (sum, length, i) => (passes[i]!.file === file ? sum + length : sum),
      0,
    )
    return { kind, state: { case: 'storedInMs', value: took * 1000 } }
  })
}

function encodePercentAt(seconds: number): number {
  return Math.floor((100 * (seconds % ENCODE_SECONDS)) / ENCODE_SECONDS)
}

/**
 * The copy queue after this many seconds: the film's two encodes, an upgrade's second one and the
 * saves of two other titles over and over, with the rest waiting.
 */
function copyQueueAt(
  seconds: number,
): MessageInitShape<typeof CopyQueueEntrySchema>[] {
  const percent = encodePercentAt(seconds)
  // As long as a real film takes, a minute for each second here.
  const left = (ENCODE_SECONDS - (seconds % ENCODE_SECONDS)) * 60
  const secondRun = Math.floor(seconds / ENCODE_SECONDS) % 2 === 1
  return [
    {
      jobId: FILM.id,
      step: CopyQueueStep.ENCODING,
      files: secondRun
        ? [...stored(H264), ...making(HEVC, percent, left)]
        : [...making(H264, percent, left), ...waiting(HEVC)],
    },
    {
      jobId: SAVING_FILM.id,
      step: CopyQueueStep.SAVING,
      files: [
        ...savingFilesAt(seconds, FILM_FILES, FILM_PASSES),
        ...waiting(HEVC),
      ],
    },
    {
      jobId: SECOND_FILM.id,
      step: CopyQueueStep.WAITING,
      files: waiting([...H264, ...HEVC]),
    },
    {
      jobId: UPGRADE.id,
      step: CopyQueueStep.WAITING,
      files: [...making(H264, 35), ...waiting(HEVC)],
    },
    {
      jobId: SECOND_RUN_UPGRADE.id,
      step: CopyQueueStep.ENCODING,
      files: [...made(H264), ...making(HEVC, percent, left)],
    },
    {
      jobId: SAVING_UPGRADE.id,
      step: CopyQueueStep.SAVING,
      files: savingFilesAt(seconds, UPGRADE_FILES, UPGRADE_PASSES),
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
 * Stands in for a downloader that makes quality copies: a film being encoded, another waiting, an
 * upgrade paused behind them, one in its second encode, and a film and an upgrade being saved. The API forgets a downloader's
 * status after 30 seconds, so this reports every second until Ctrl-C.
 */
export async function cinemaCopyQueue(ctx: SeedContext): Promise<void> {
  if (!LOOPBACK_HOSTS.has(new URL(ctx.databaseUrl).hostname)) {
    throw new Error('this scenario only writes to a Postgres on this machine')
  }
  const { cinemaSources } = await signInSuperAdmin(ctx)
  await addJobs(ctx.databaseUrl)
  ctx.log(`Reporting copy work to ${ctx.portalUrl}. Press Ctrl-C to stop.`)

  for (let seconds = 0; !ctx.signal?.aborted; seconds++) {
    const downloader = { ...DOWNLOADER, copyQueue: copyQueueAt(seconds) }
    const reports = await Promise.all([
      cinemaSources.reportDownloadProgress({
        jobId: UPGRADE.id,
        leaseToken: UPGRADE.leaseToken,
        downloadedBytes: 24n * GIB,
        totalBytes: 24n * GIB,
        step: DownloadStep.WAITING_FOR_COPIES,
        copy: { kind: CopyKind.H264_1080P, percent: 35 },
        downloader,
      }),
      cinemaSources.reportDownloadProgress({
        jobId: SECOND_RUN_UPGRADE.id,
        leaseToken: SECOND_RUN_UPGRADE.leaseToken,
        downloadedBytes: 24n * GIB,
        totalBytes: 24n * GIB,
        step: DownloadStep.COPYING,
        copy: { kind: HEVC[0], percent: encodePercentAt(seconds) },
        downloader,
      }),
      cinemaSources.reportDownloadProgress({
        jobId: SAVING_UPGRADE.id,
        leaseToken: SAVING_UPGRADE.leaseToken,
        downloadedBytes: 16n * GIB,
        totalBytes: 16n * GIB,
        step: DownloadStep.SAVING,
        downloader,
      }),
    ])
    if (reports.some(({ cancelled }) => cancelled)) {
      ctx.log('An upgrade was cancelled, so there is nothing left to report')
      return
    }
    await sleep(REPORT_MS)
  }
}
