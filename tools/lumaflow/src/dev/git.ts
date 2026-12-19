import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface Worktree {
  readonly path: string
  // Git still lists a worktree whose folder is gone until git worktree prune runs.
  readonly prunable: boolean
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], { cwd })
  return stdout
}

// A locked worktree whose folder is missing, for example on an unmounted disk, is not prunable.
async function realOrListedPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return path
    throw err
  }
}

export function parseWorktreeList(porcelain: string): Worktree[] {
  const worktrees: Worktree[] = []
  for (const block of porcelain.split(/\n\s*\n/)) {
    const lines = block.split('\n')
    const head = lines.find((line) => line.startsWith('worktree '))
    if (!head) continue
    worktrees.push({
      path: head.slice('worktree '.length),
      prunable: lines.some((line) => line.startsWith('prunable')),
    })
  }
  return worktrees
}

// Lists every worktree with its real path; the first entry is the main checkout.
export async function listWorktrees(cwd: string): Promise<Worktree[]> {
  const listed = parseWorktreeList(
    await git(cwd, ['worktree', 'list', '--porcelain']),
  )
  return Promise.all(
    listed.map(async (wt) => ({
      ...wt,
      path: wt.prunable ? wt.path : await realOrListedPath(wt.path),
    })),
  )
}

export async function mainCheckout(cwd: string): Promise<string> {
  const [main] = await listWorktrees(cwd)
  if (!main) {
    throw new Error(`no git worktrees found from ${cwd}`)
  }
  return main.path
}

export async function worktreeRoot(cwd: string): Promise<string> {
  return realpath((await git(cwd, ['rev-parse', '--show-toplevel'])).trim())
}
