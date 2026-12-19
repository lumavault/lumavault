import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cp, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// Copies a directory using copy-on-write on APFS or reflink filesystems when available,
// falling back to a standard recursive copy if the filesystem does not support reflinks.
// With cloneOnly, a failed clone throws instead, for trees too large to copy in full.
export async function cloneDir(
  src: string,
  dest: string,
  options: { cloneOnly?: boolean } = {},
): Promise<void> {
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })

  let entries: string[]
  try {
    entries = await readdir(src)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return
    }
    throw err
  }
  if (entries.length === 0) {
    return
  }

  if (process.platform === 'darwin') {
    try {
      await execFileAsync('cp', ['-cR', `${src}/.`, dest])
      return
    } catch (err) {
      if (options.cloneOnly) throw err
      // Fall through to standard recursive copy on non-APFS or cross-volume targets.
    }
  } else if (process.platform === 'linux') {
    try {
      await execFileAsync('cp', [
        options.cloneOnly ? '--reflink=always' : '--reflink=auto',
        '-R',
        `${src}/.`,
        dest,
      ])
      return
    } catch (err) {
      if (options.cloneOnly) throw err
      // Fall through to standard recursive copy when GNU cp or reflink is unavailable.
    }
  }

  if (options.cloneOnly) {
    throw new Error(`cannot clone ${src} on ${process.platform}`)
  }
  await cp(src, dest, { recursive: true, force: true })
}

export async function writeJsonAtomic(
  filePath: string,
  data: unknown,
): Promise<void> {
  const parent = dirname(filePath)
  await mkdir(parent, { recursive: true })
  const tmpPath = join(
    parent,
    `.tmp-${process.pid}-${randomBytes(6).toString('hex')}.json`,
  )
  await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmpPath, filePath)
}
