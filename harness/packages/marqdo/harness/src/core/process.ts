/**
 * Bounded, fixed-argv subprocess execution.
 *
 * The Harness never builds a shell command. Arguments are passed as an array to
 * `spawn`, the child gets a scrubbed environment (no model credentials), output
 * is captured up to an explicit cap, and a timeout or cancellation kills the
 * whole process group so no descendant survives the call.
 *
 * @module @marqdo/mqdh-harness/core/process
 */

import { spawn } from 'node:child_process'

/** Environment variables forwarded to Marqdo children by default. */
export const FORWARDED_ENV = [
  'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'TERM',
] as const

/** Either a monotonic clock duration or an absolute `performance.now()` deadline. */
export interface RunLimits {
  /** Hard wall-clock timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Maximum captured bytes per stream. */
  readonly maxOutputBytes?: number
  /** Cancellation forwarded from the tool call. */
  readonly signal?: AbortSignal
}

/** One completed child execution. */
export interface RunResult {
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
  /** True when the wall-clock deadline was reached. */
  readonly timedOut: boolean
  /** True when the caller's signal aborted the child. */
  readonly aborted: boolean
  /** True when a stream exceeded its capture cap (the rest is discarded). */
  readonly truncated: boolean
  readonly durationMs: number
}

/** Subprocess rejected before spawn. */
export class ProcessRejectedError extends Error {
  override name = 'ProcessRejectedError'
}

/**
 * Build the child environment from an allowlist.
 * @param extra - explicit values the caller owns (never inherited wholesale).
 */
export function scrubbedEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const name of FORWARDED_ENV) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  for (const [name, value] of Object.entries(extra)) {
    if (value !== undefined) env[name] = value
  }
  return env
}

/**
 * Execute one absolute-program invocation with a fixed argv array.
 * @param command - absolute executable path.
 * @param args - argument vector, never shell-quoted.
 * @param options - cwd, environment additions and limits.
 */
export async function runProcess(
  command: string,
  args: readonly string[],
  options: { cwd: string; env?: Record<string, string | undefined>; limits?: RunLimits },
): Promise<RunResult> {
  if (!command.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(command)) {
    throw new ProcessRejectedError(`program must be an absolute path: ${command}`)
  }
  const limits = options.limits ?? {}
  const maxBytes = limits.maxOutputBytes ?? 4 * 1024 * 1024
  const started = performance.now()
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: scrubbedEnv(options.env),
    shell: false,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let truncated = false
  let timedOut = false
  let aborted = false
  const out: Buffer[] = []
  const err: Buffer[] = []
  let outBytes = 0
  let errBytes = 0
  const collect = (buffer: Buffer[], bytes: number, chunk: Buffer): number => {
    if (bytes >= maxBytes) {
      truncated = true
      return bytes
    }
    const room = maxBytes - bytes
    const slice = chunk.byteLength > room ? chunk.subarray(0, room) : chunk
    buffer.push(slice)
    if (chunk.byteLength > room) truncated = true
    return bytes + slice.byteLength
  }
  child.stdout?.on('data', (chunk: Buffer) => { outBytes = collect(out, outBytes, chunk) })
  child.stderr?.on('data', (chunk: Buffer) => { errBytes = collect(err, errBytes, chunk) })

  const killGroup = (): void => {
    if (child.pid === undefined) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
  let timeoutHandle: NodeJS.Timeout | undefined
  if (limits.timeoutMs !== undefined && limits.timeoutMs > 0) {
    timeoutHandle = setTimeout(() => {
      timedOut = true
      killGroup()
    }, limits.timeoutMs)
    timeoutHandle.unref()
  }
  const onAbort = (): void => {
    aborted = true
    killGroup()
  }
  if (limits.signal) {
    if (limits.signal.aborted) onAbort()
    else limits.signal.addEventListener('abort', onAbort, { once: true })
  }
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((accept) => {
    child.once('error', () => accept({ code: null, signal: null }))
    child.once('close', (code, signal) => accept({ code, signal }))
  })
  const settled = await exit
  if (timeoutHandle) clearTimeout(timeoutHandle)
  limits.signal?.removeEventListener('abort', onAbort)
  // A detached child that ignores the group kill must not hold the caller.
  if (child.exitCode === null && child.signalCode === null) killGroup()
  return {
    exitCode: settled.code,
    signal: settled.signal,
    stdout: Buffer.concat(out).toString('utf8'),
    stderr: Buffer.concat(err).toString('utf8'),
    timedOut,
    aborted,
    truncated,
    durationMs: Math.round(performance.now() - started),
  }
}

/** Kill a process group by leader pid (used by tests and supervisors). */
export function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ESRCH' && code !== 'EPERM') throw error
  }
}
