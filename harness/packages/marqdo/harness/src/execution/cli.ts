/**
 * Marqdo CLI adapter with fixed argv and verified Observation results.
 *
 * One absolute CLI path, one explicit argument vector, one observation file per
 * run. The adapter never evaluates Marqdo expressions itself, never parses
 * stdout for success, and never runs a document twice to collect results.
 *
 * @module @marqdo/mqdh-harness/execution/cli
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { digestBytes, digestFile, readText } from '../core/fsx.ts'
import { runProcess } from '../core/process.ts'
import type { RunLimits, RunResult } from '../core/process.ts'
import { validateObservation, validateSnapshot } from '../core/observation.ts'
import type { ObservationSummary } from '../core/observation.ts'
import { parseAnalysis } from './analysis.ts'
import type { AnalysisView } from './analysis.ts'

/** Sandbox mode accepted by the current CLI contract. */
export type SandboxMode = 'pure' | 'project' | 'strict'

/** Explicit resource grants; every list is validated before argv construction. */
export interface Grants {
  readonly read?: readonly string[] | undefined
  readonly write?: readonly string[] | undefined
  readonly net?: readonly string[] | undefined
  readonly env?: readonly string[] | undefined
  readonly process?: readonly string[] | undefined
  readonly random?: boolean
  readonly foreign?: boolean
}

/** A checked document plus the exact Analysis it produced. */
export interface CheckedDocument {
  readonly relativePath: string
  readonly sourceDigest: string
  readonly analysis: AnalysisView
  readonly run: RunResult
}

/** One real execution with its validated Observation. */
export interface ExecutedDocument {
  readonly relativePath: string
  readonly functionName: string | undefined
  readonly args: readonly string[]
  readonly mode: SandboxMode
  readonly grants: Grants
  readonly analysisDigest: string
  readonly observation: ObservationSummary
  readonly observationText: string
  readonly run: RunResult
}

/** Rejected before any process starts. */
export class ExecutionRejectedError extends Error {
  override name = 'ExecutionRejectedError'
}

/** Validate one grant string shared by read/write globs. */
function checkProjectGlob(value: string, label: string): string {
  if (value.trim() !== value || value === '') throw new ExecutionRejectedError(`empty ${label} grant`)
  if (isAbsolute(value) || /^[A-Za-z]:/.test(value)) throw new ExecutionRejectedError(`${label} grant must be project-relative: ${value}`)
  const segments = value.split('/')
  if (segments.includes('..')) throw new ExecutionRejectedError(`${label} grant escapes the project: ${value}`)
  if (value.includes('\0')) throw new ExecutionRejectedError(`${label} grant contains NUL`)
  return value
}

/** Validate a host grant. */
function checkHost(value: string): string {
  if (!/^[A-Za-z0-9.:[\]_-]+$/.test(value)) throw new ExecutionRejectedError(`invalid net grant: ${value}`)
  return value
}

/** Validate an environment variable name. */
function checkEnvName(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new ExecutionRejectedError(`invalid env grant: ${value}`)
  return value
}

/** Validate an exact program path grant. */
function checkProgram(value: string): string {
  if (!isAbsolute(value)) throw new ExecutionRejectedError(`process grant must be an absolute program path: ${value}`)
  return value
}

/** Build the grant flags for one mode. */
export function grantArguments(mode: SandboxMode, grants: Grants): string[] {
  const args: string[] = ['--mode', mode]
  if (mode === 'pure') {
    // `pure` has no filesystem/network/process capability; explicit grants are a
    // contradiction, not a silent upgrade.
    if (grants.read?.length || grants.write?.length || grants.net?.length || grants.env?.length
      || grants.process?.length || grants.random || grants.foreign) {
      throw new ExecutionRejectedError('pure mode cannot carry resource grants')
    }
    return args
  }
  for (const value of grants.read ?? []) args.push('--allow-read', checkProjectGlob(value, 'read'))
  for (const value of grants.write ?? []) args.push('--allow-write', checkProjectGlob(value, 'write'))
  for (const value of grants.net ?? []) args.push('--allow-net', checkHost(value))
  for (const value of grants.env ?? []) args.push('--allow-env', checkEnvName(value))
  for (const value of grants.process ?? []) args.push('--allow-process', checkProgram(value))
  if (grants.random) args.push('--allow-random')
  if (grants.foreign) args.push('--allow-foreign')
  return args
}

/**
 * Validate one `name=value` argument. The value remains an official Marqdo
 * constant expression evaluated by the CLI, never by the Harness.
 */
export function checkArgument(argument: string, maxBytes = 4096): string {
  if (Buffer.byteLength(argument, 'utf8') > maxBytes) throw new ExecutionRejectedError('argument exceeds its size limit')
  const equals = argument.indexOf('=')
  if (equals <= 0) throw new ExecutionRejectedError(`argument must be name=value: ${argument}`)
  const name = argument.slice(0, equals)
  if (name.startsWith('-') || name.includes('\0') || name.includes('=')) {
    throw new ExecutionRejectedError(`invalid argument name: ${name}`)
  }
  if (argument.slice(equals + 1).length === 0) throw new ExecutionRejectedError(`argument has no value: ${name}`)
  return argument
}

/** Resolve and verify one document path inside a workspace. */
export function documentPath(workspace: string, relativePath: string): string {
  if (relativePath === '' || isAbsolute(relativePath) || /^[A-Za-z]:/.test(relativePath)) {
    throw new ExecutionRejectedError(`document path must be workspace-relative: ${relativePath}`)
  }
  const absolute = resolve(workspace, relativePath)
  const root = resolve(workspace)
  const within = relative(root, absolute)
  if (within === '' || within.startsWith('..') || isAbsolute(within)) {
    throw new ExecutionRejectedError(`document path escapes the workspace: ${relativePath}`)
  }
  return absolute
}

/** The Marqdo executable plus its verified identity. */
export class MarqdoCli {
  readonly bin: string
  readonly version: string | undefined
  readonly sourceSha: string | undefined
  readonly #workspace: string
  readonly #tmp: string

  constructor(options: {
    bin: string
    workspace: string
    tmp: string
    version?: string | undefined
    sourceSha?: string | undefined
  }) {
    if (!isAbsolute(options.bin)) throw new ExecutionRejectedError(`CLI path must be absolute: ${options.bin}`)
    this.bin = options.bin
    this.#workspace = resolve(options.workspace)
    this.#tmp = resolve(options.tmp)
    this.version = options.version
    this.sourceSha = options.sourceSha
  }

  /** Run static checking and parse Analysis revision 3. */
  async check(relativePath: string, limits: RunLimits = {}): Promise<CheckedDocument> {
    const absolute = documentPath(this.#workspace, relativePath)
    await mkdir(this.#tmp, { recursive: true, mode: 0o700 })
    const analysisPath = join(this.#tmp, `analysis-${randomBytes(8).toString('hex')}.json`)
    try {
      const run = await runProcess(this.bin, ['check', relativePath, '--emit', analysisPath], {
        cwd: this.#workspace,
        limits: { timeoutMs: 120_000, maxOutputBytes: 4 * 1024 * 1024, ...limits },
      })
      if (run.exitCode !== 0) {
        throw new ExecutionRejectedError(
          `marqdo check failed (exit ${String(run.exitCode)}): ${firstLines(run.stderr || run.stdout, 20)}`,
        )
      }
      const text = await readText(analysisPath)
      if (text === undefined) throw new ExecutionRejectedError('marqdo check produced no Analysis file')
      const digest = digestBytes(text)
      const analysis = parseAnalysis(JSON.parse(text), digest)
      const sourceDigest = await digestFile(absolute)
      return { relativePath, sourceDigest, analysis, run }
    } finally {
      await unlink(analysisPath).catch(() => undefined)
    }
  }

  /** Execute `run` or `call` once and validate the Observation stream. */
  async execute(options: {
    relativePath: string
    action: 'run' | 'call'
    functionName?: string | undefined
    args?: readonly string[] | undefined
    mode?: SandboxMode | undefined
    grants?: Grants | undefined
    expectedAnalysisDigest?: string | undefined
    limits?: RunLimits | undefined
  }): Promise<ExecutedDocument> {
    documentPath(this.#workspace, options.relativePath)
    const mode = options.mode ?? 'pure'
    const grants = options.grants ?? {}
    const args = (options.args ?? []).map(argument => checkArgument(argument))
    const argv: string[] = [options.action, options.relativePath]
    if (options.action === 'call') {
      if (!options.functionName) throw new ExecutionRejectedError('call requires a function name')
      argv.push(options.functionName)
    } else if (options.functionName) {
      throw new ExecutionRejectedError('run does not accept a function name')
    }
    for (const argument of args) argv.push('--arg', argument)
    argv.push(...grantArguments(mode, grants))
    await mkdir(this.#tmp, { recursive: true, mode: 0o700 })
    const observationPath = join(this.#tmp, `observation-${randomBytes(8).toString('hex')}.jsonl`)
    // Strict executions consume the JSON snapshot on stdout; the observation file
    // is the same event stream and stays the single validated source.
    argv.push('--output', mode === 'strict' ? 'json' : 'jsonl', '--observation-file', observationPath)
    try {
      const run = await runProcess(this.bin, argv, {
        cwd: this.#workspace,
        limits: { timeoutMs: 300_000, maxOutputBytes: 8 * 1024 * 1024, ...options.limits },
      })
      const snapshotText = (await readText(observationPath)) ?? ''
      const observation = snapshotText.trim() === ''
        ? validateObservation(run.stdout, options.expectedAnalysisDigest)
        : validateSnapshot(snapshotText, options.expectedAnalysisDigest)
      // Cross-check the two physical forms when stdout is a JSONL stream. The
      // snapshot is authoritative for the run summary; a disagreement is a
      // protocol violation, not a success.
      if (mode !== 'strict' && run.stdout.trim() !== '') {
        const stream = validateObservation(run.stdout, options.expectedAnalysisDigest)
        if (stream.violations.length === 0 && observation.violations.length === 0) {
          if (stream.runId !== observation.runId) observation.violations.push('stdout and snapshot run ids differ')
          if (stream.analysisDigest !== observation.analysisDigest) observation.violations.push('stdout and snapshot Analysis digests differ')
          if (stream.status !== observation.status) observation.violations.push('stdout and snapshot statuses differ')
          if (stream.eventCount !== observation.eventCount) observation.violations.push('stdout and snapshot event counts differ')
        }
        if (stream.violations.length > 0) observation.violations.push(...stream.violations.map(violation => `stdout: ${violation}`))
      }
      if (run.timedOut) observation.violations.push('process timed out')
      if (run.aborted) observation.violations.push('process was cancelled')
      if (run.truncated) observation.violations.push('captured output was truncated')
      if (run.exitCode !== 0 && observation.status === 'completed') {
        observation.violations.push(`CLI exited ${String(run.exitCode)} after a completed run`)
      }
      if (observation.violations.length > 0 && observation.status === 'completed') {
        // A completed run with any protocol violation is not a success.
        ;(observation as { status: string }).status = 'incomplete'
        ;(observation as { value: unknown }).value = undefined
      }
      return {
        relativePath: options.relativePath,
        functionName: options.functionName,
        args,
        mode,
        grants,
        analysisDigest: observation.analysisDigest ?? '',
        observation,
        observationText: snapshotText,
        run,
      }
    } finally {
      await unlink(observationPath).catch(() => undefined)
    }
  }

  /** Read the CLI version string from a verified binary. */
  static async probe(bin: string, workspace: string): Promise<{ version: string; sourceSha: string | undefined }> {
    const run = await runProcess(bin, ['--version'], {
      cwd: workspace,
      limits: { timeoutMs: 30_000, maxOutputBytes: 64 * 1024 },
    })
    if (run.exitCode !== 0) throw new ExecutionRejectedError(`marqdo --version failed: ${firstLines(run.stderr, 5)}`)
    const version = run.stdout.trim().split(/\s+/).pop() ?? ''
    if (!/^\d+\.\d+\.\d+/.test(version)) throw new ExecutionRejectedError(`unexpected marqdo version: ${run.stdout.trim()}`)
    return { version, sourceSha: undefined }
  }
}

/** First `count` non-empty lines, bounded for error messages. */
export function firstLines(text: string, count: number): string {
  return text.split(/\r?\n/).filter(line => line.trim() !== '').slice(0, count).join('\n')
}

/** Read an Analysis file written elsewhere (Web diagnostics). */
export async function readAnalysisFile(path: string): Promise<AnalysisView> {
  const text = await readFile(path, 'utf8')
  return parseAnalysis(JSON.parse(text), digestBytes(text))
}
