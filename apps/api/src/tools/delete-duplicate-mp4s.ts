// Lists the stored MP4s whose title already plays from HLS, and with --delete deletes them for
// good. Run by hand only; nothing in the server or the migrations calls it. See docs/NAS.md,
// Free the space of duplicate MP4s.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadConfig } from '#/config.js'
import {
  listStoredMp4s,
  type StoredMp4,
} from '#/data/cinema/media-file/get-stored-mp4.js'
import {
  clearMediaFileMp4,
  lockMediaFileById,
} from '#/data/cinema/media-file/update-media-file.js'
import { createPendingReleases } from '#/data/cinema/pending-release/create-pending-release.js'
import { deletePendingRelease } from '#/data/cinema/pending-release/delete-pending-release.js'
import { createDatabase } from '#/db/index.js'
import { createStorageGateway } from '#/lib/storage-gateway.js'
import type { ModuleContext } from '#/server/modules.js'
import { episodeDisplayTitle } from '#/services/cinema-library/index.js'
import { releaseObject } from '#/services/quotas/index.js'

type ToolContext = Pick<ModuleContext, 'db' | 'gateway'>
type Print = (line: string) => void

/** Why a title still needs its MP4, or null when the MP4 is a duplicate of its HLS pieces. */
export function keepReason(mp4: StoredMp4): string | null {
  if (!mp4.hasHlsVideo) {
    return 'it has no HLS video'
  }
  if (!mp4.hasStoredAudio) {
    return 'it has no audio track stored on its own'
  }
  if (mp4.hasAudioOnlyInMp4) {
    return 'some of its audio tracks are only in the MP4'
  }
  if (mp4.hasReleasedObject) {
    return 'some of its stored files are already released'
  }
  return null
}

/**
 * Deletes one file's MP4 if it is still a duplicate, and returns the bytes freed, or null when
 * the MP4 was kept or is gone. The file stops naming the MP4 in the transaction that queues its
 * release, so a crash or a failed Gateway delete after that is finished by the upgrade worker's
 * next pass.
 */
export async function deleteDuplicateMp4(
  ctx: ToolContext,
  mediaFileId: string,
): Promise<bigint | null> {
  const mp4 = await ctx.db.transaction(async (tx) => {
    // The lock keeps a finishing re-download from replacing the file between check and update.
    if (!(await lockMediaFileById(tx, mediaFileId))) {
      return null
    }
    const [current] = await listStoredMp4s(tx, mediaFileId)
    if (!current || keepReason(current) !== null) {
      return null
    }
    await clearMediaFileMp4(tx, mediaFileId)
    await createPendingReleases(tx, [current.objectId], new Date())
    return current
  })
  if (!mp4) {
    return null
  }
  await releaseObject(ctx, mp4.objectId)
  await deletePendingRelease(ctx.db, mp4.objectId)
  return mp4.sizeBytes
}

/** Lists every stored MP4, then deletes the duplicates when asked. Returns how many failed. */
export async function runDeleteDuplicateMp4s(
  ctx: ToolContext,
  options: { delete: boolean; print: Print },
): Promise<number> {
  const { print } = options
  const mp4s = (await listStoredMp4s(ctx.db))
    .map((mp4) => ({ ...mp4, title: titleOf(mp4), keep: keepReason(mp4) }))
    .sort((a, b) => a.title.localeCompare(b.title, 'en', { numeric: true }))
  const duplicates = mp4s.filter((mp4) => mp4.keep === null)
  const kept = mp4s.filter((mp4) => mp4.keep !== null)

  print(`MP4s to keep: ${kept.length}, ${formatGib(totalBytes(kept))}`)
  for (const mp4 of kept) {
    print(`  ${mp4.title}, ${formatGib(mp4.sizeBytes)}: ${mp4.keep}`)
  }
  print(
    `MP4s to delete: ${duplicates.length}, ${formatGib(totalBytes(duplicates))}`,
  )
  if (!options.delete) {
    for (const mp4 of duplicates) {
      print(`  ${mp4.title}, ${formatGib(mp4.sizeBytes)}`)
    }
    print(
      duplicates.length > 0
        ? 'Nothing was deleted. To delete these MP4s for good, run this again with --delete. Anyone watching one of them at that moment is cut off.'
        : 'Nothing to delete.',
    )
    return 0
  }

  let deleted = 0
  let freed = 0n
  let failed = 0
  for (const mp4 of duplicates) {
    try {
      const bytes = await deleteDuplicateMp4(ctx, mp4.mediaFileId)
      if (bytes === null) {
        print(`  Skipped ${mp4.title}: it changed since it was listed`)
        continue
      }
      deleted += 1
      freed += bytes
      print(`  Deleted ${mp4.title}, ${formatGib(bytes)}`)
    } catch (err) {
      failed += 1
      print(`  Failed ${mp4.title}: ${(err as Error).message}`)
    }
  }
  print(`Deleted ${deleted}, freed ${formatGib(freed)}.`)
  if (failed > 0) {
    print(
      `${failed} failed. Run this again: it retries the ones it still lists, and the API retries the rest every 10 minutes.`,
    )
  }
  return failed
}

function titleOf(mp4: StoredMp4): string {
  if (mp4.movie) {
    return mp4.movie.title
  }
  if (mp4.series && mp4.episode) {
    return episodeDisplayTitle(
      mp4.series.title,
      mp4.episode.seasonNumber,
      mp4.episode.episodeNumber,
    )
  }
  return mp4.filename
}

function totalBytes(mp4s: StoredMp4[]): bigint {
  return mp4s.reduce((total, mp4) => total + mp4.sizeBytes, 0n)
}

function formatGib(bytes: bigint): string {
  return `${(Number(bytes) / 1024 ** 3).toFixed(1)} GiB`
}

async function runCli(): Promise<void> {
  // A mistyped flag throws here, before anything is read or deleted.
  const { values } = parseArgs({
    options: { delete: { type: 'boolean', default: false } },
  })
  const config = loadConfig(process.env)
  const database = createDatabase(config.databaseUrl)
  try {
    const failed = await runDeleteDuplicateMp4s(
      {
        db: database.db,
        gateway: createStorageGateway({
          baseUrl: config.gatewayInternalUrl,
          serviceKey: config.serviceKey,
        }),
      },
      { delete: values.delete, print: (line) => console.info(line) },
    )
    process.exitCode = failed > 0 ? 1 : 0
  } finally {
    await database.close()
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await runCli()
}
