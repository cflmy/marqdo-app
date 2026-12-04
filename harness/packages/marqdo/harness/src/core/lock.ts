/**
 * Cross-process lock used by ecosystem transactions.
 *
 * MQDH is a single-user application but two tasks (or a CLI and the Web UI) may
 * race on the active environment pointer. A lock file created with `O_EXCL`
 * serialises them; a lock whose owner is gone is reclaimed only after the
 * documented stale interval, never immediately.
 *
 * @module @marqdo/mqdh-harness/core/lock
 */

import { open, readFile, stat, unlink } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

/** Default age after which a lock without a live owner may be reclaimed. */
export const DEFAULT_STALE_MS = 10 * 60 * 1000

/** Lock acquisition failure. */
export class LockTimeoutError extends Error {
  override name = 'LockTimeoutError'
}

interface LockRecord {
  readonly pid: number
  readonly created: number
}

/**
 * Acquire a lock file with bounded waiting and stale-owner recovery.
 * @param path - absolute lock path.
 * @param options - wait budget, poll interval and stale threshold.
 * @returns an idempotent release function.
 */
export async function acquireLock(
  path: string,
  options: { waitMs?: number; pollMs?: number; staleMs?: number } = {},
): Promise<() => Promise<void>> {
  const waitMs = options.waitMs ?? 30_000
  const pollMs = options.pollMs ?? 50
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      const handle = await open(path, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, created: Date.now() } satisfies LockRecord))
        await handle.sync()
      } finally {
        await handle.close()
      }
      let released = false
      return async () => {
        if (released) return
        released = true
        await unlink(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const reclaim = await staleLock(path, staleMs)
    if (reclaim) continue
    if (Date.now() >= deadline) {
      throw new LockTimeoutError(`timed out waiting for lock: ${path}`)
    }
    await sleep(pollMs)
  }
}

/** Whether the recorded owner is provably gone and the lock old enough. */
async function staleLock(path: string, staleMs: number): Promise<boolean> {
  let info
  try {
    info = await stat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
  if (Date.now() - info.mtimeMs < staleMs) return false
  let record: LockRecord | undefined
  try {
    record = JSON.parse(await readFile(path, 'utf8')) as LockRecord
  } catch {
    record = undefined
  }
  if (record && Number.isInteger(record.pid) && record.pid > 0 && processAlive(record.pid)) return false
  await unlink(path).catch(() => undefined)
  return true
}

/** Best-effort liveness check for the recorded owner. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Run `body` while holding the lock; the lock is always released. */
export async function withLock<T>(
  path: string,
  body: () => Promise<T>,
  options?: { waitMs?: number; pollMs?: number; staleMs?: number },
): Promise<T> {
  const release = await acquireLock(path, options)
  try {
    return await body()
  } finally {
    await release()
  }
}
