import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// Finds one regular file under dir to test a clone with, or null when there is none.
async function findSampleFile(dir: string): Promise<string | null> {
  const pending = [dir]
  while (pending.length > 0) {
    const current = pending.pop()!
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw err
    }
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isFile()) return full
      if (entry.isDirectory()) pending.push(full)
    }
  }
  return null
}

// macOS cp -c silently falls back to a full copy, so check for one APFS volume instead.
async function isApfsVolume(path: string): Promise<boolean> {
  const { stdout: df } = await execFileAsync('df', ['-P', path])
  const fields = df.trim().split('\n').at(-1)?.split(/\s+/) ?? []
  const mountPoint = fields.slice(5).join(' ')
  const { stdout: mounts } = await execFileAsync('mount')
  return mounts
    .split('\n')
    .some((line) => line.includes(` on ${mountPoint} (apfs`))
}

async function canClone(sample: string, destParent: string): Promise<boolean> {
  if (process.platform === 'darwin') {
    const [src, dest] = await Promise.all([stat(sample), stat(destParent)])
    return src.dev === dest.dev && (await isApfsVolume(destParent))
  }
  if (process.platform === 'linux') {
    const probe = join(
      destParent,
      `.lumaflow-clone-probe-${randomBytes(6).toString('hex')}`,
    )
    try {
      await execFileAsync('cp', ['--reflink=always', sample, probe])
      return true
    } catch {
      return false
    } finally {
      await rm(probe, { force: true })
    }
  }
  return false
}

// Refuses before cloneDir would fall back to a full copy, which for the media library would
// fill the disk.
export async function assertCanClone(
  srcDir: string,
  destParent: string,
): Promise<void> {
  const sample = await findSampleFile(srcDir)
  if (!sample) return
  await mkdir(destParent, { recursive: true })
  if (!(await canClone(sample, destParent))) {
    throw new Error(
      `cannot clone ${srcDir} into ${destParent} copy-on-write; refusing to make a full copy. Both must be on one APFS volume (macOS) or a reflink filesystem (Linux).`,
    )
  }
}
