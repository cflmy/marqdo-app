/**
 * Scoped invocation contract for confirmed local workflow steps.
 *
 * A scoped step binds one checked document, exact target function and
 * signature, Analysis digest, project lock digest, sandbox mode, grants,
 * rule version, execution budget and session-pinned environment. Once bound,
 * execution inside the scope cannot switch targets, escalate permissions,
 * bypass source/lock staleness, or exceed its budget.
 *
 * @module @marqdo/mqdh-harness/execution/scope
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { digestFile, readJson, writeJsonAtomic } from '../core/fsx.ts'
import { formatSignature } from './analysis.ts'
import type { CheckedDocument, Grants, SandboxMode } from './cli.ts'
import { resolveDocument } from '../workspace.ts'

/** Persisted scope record schema. */
export const SCOPED_STEP_SCHEMA = 'marqdo.mqdh.scoped-step'

/** Lifecycle state of a scoped invocation step. */
export type ScopedStepStatus = 'active' | 'completed' | 'cancelled' | 'exhausted'

/** Execution budget bound to one scoped step. */
export interface ScopedStepBudget {
  readonly max_runs: number
  readonly runs_used: number
  readonly max_run_ms: number
}

/** One persisted run reference inside a scoped step. */
export interface ScopedStepRunRef {
  readonly run_id: string
  readonly executed_at: string
  readonly status: string
  readonly arguments: readonly string[]
  readonly environment_id: string | null
  readonly value_render: string | null
}

/** Persisted scoped invocation record. */
export interface ScopedStepRecord {
  readonly schema: typeof SCOPED_STEP_SCHEMA
  readonly schema_version: 1
  readonly step_id: string
  readonly session_id: string
  readonly rule_version: string
  readonly created_at: string
  readonly updated_at: string
  readonly workspace: string
  readonly document: string
  readonly document_digest: string
  readonly action: 'run' | 'call'
  readonly function_name: string | null
  readonly signature: string | null
  readonly analysis_digest: string
  readonly environment_id: string | null
  readonly lock_digest: string | null
  readonly mode: SandboxMode
  readonly grants: Grants
  readonly budget: ScopedStepBudget
  readonly status: ScopedStepStatus
  readonly cancel_reason: string | null
  readonly runs: readonly ScopedStepRunRef[]
}

/** Input to create a new scoped invocation step. */
export interface CreateScopedStepInput {
  readonly sessionId: string
  readonly ruleVersion: string
  readonly workspace: string
  readonly checked: CheckedDocument
  readonly action: 'run' | 'call'
  readonly functionName?: string | undefined
  readonly mode: SandboxMode
  readonly grants: Grants
  readonly environmentId: string | null
  readonly maxRuns?: number | undefined
  readonly maxRunMs?: number | undefined
}

/** Scope violation with a stable machine-readable code. */
export class ScopeError extends Error {
  override name = 'ScopeError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Validate a safe identifier for step/session/rule fields. */
function assertToken(value: string, label: string): string {
  const trimmed = value.trim()
  if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(trimmed) || trimmed.includes('..')) {
    throw new ScopeError('scope.invalid_identifier', `invalid ${label}: ${value}`)
  }
  return trimmed
}

/** Optional `marqdo.lock` digest of one workspace. */
async function workspaceLockDigest(workspace: string): Promise<string | null> {
  try {
    return await digestFile(join(workspace, 'marqdo.lock'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Whether `requested` grants stay within `allowed` grants. */
function grantsWithinBound(requested: Grants, allowed: Grants): boolean {
  const subset = (req: readonly string[] | undefined, allow: readonly string[] | undefined): boolean => {
    if (!req || req.length === 0) return true
    const allowedSet = new Set(allow ?? [])
    return req.every(item => allowedSet.has(item))
  }
  if (!subset(requested.read, allowed.read)) return false
  if (!subset(requested.write, allowed.write)) return false
  if (!subset(requested.net, allowed.net)) return false
  if (!subset(requested.env, allowed.env)) return false
  if (!subset(requested.process, allowed.process)) return false
  if (requested.random === true && allowed.random !== true) return false
  if (requested.foreign === true && allowed.foreign !== true) return false
  return true
}

/** Sandbox strictness order (lower is stricter). */
function modeRank(mode: SandboxMode): number {
  switch (mode) {
    case 'pure': return 0
    case 'strict': return 1
    case 'project': return 2
  }
}

/** Durable store and guard for scoped local execution steps. */
export class ScopedStepStore {
  readonly #dir: string

  constructor(directory: string) {
    this.#dir = directory
  }

  /** File path for one step record. */
  #pathOf(stepId: string): string {
    const id = assertToken(stepId, 'step id')
    return join(this.#dir, `${id}.json`)
  }

  /**
   * Bind a newly approved scoped invocation step.
   * @param input - checked document, target identity, rule version, mode, grants and budget.
   * @returns the persisted scoped step record.
   */
  async create(input: CreateScopedStepInput): Promise<ScopedStepRecord> {
    const sessionId = assertToken(input.sessionId, 'session id')
    const ruleVersion = assertToken(input.ruleVersion, 'rule version')
    const maxRuns = input.maxRuns ?? 10
    const maxRunMs = input.maxRunMs ?? 300_000
    if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 1000) {
      throw new ScopeError('scope.invalid_budget', 'maxRuns must be an integer between 1 and 1000')
    }
    if (!Number.isFinite(maxRunMs) || maxRunMs <= 0) {
      throw new ScopeError('scope.invalid_budget', 'maxRunMs must be a positive number')
    }
    const errors = input.checked.analysis.diagnostics.filter(diagnostic => diagnostic.severity === 'error')
    if (errors.length > 0) {
      throw new ScopeError('scope.check_failed', `cannot bind scope with ${errors.length} analysis error(s)`)
    }
    let signature: string | null = null
    let normalizedFunction: string | null = null
    if (input.action === 'call') {
      const requested = input.functionName?.trim()
      if (!requested) {
        throw new ScopeError('scope.missing_function', 'call scope requires a function name')
      }
      const matches = input.checked.analysis.functions.filter((fn) => {
        const qualified = fn.namespace ? `${fn.namespace}.${fn.localName}` : fn.localName
        return qualified === requested || fn.localName === requested
      })
      if (matches.length === 0) {
        throw new ScopeError('scope.function_not_found', `function not found in analysis: ${requested}`)
      }
      if (matches.length > 1) {
        throw new ScopeError('scope.ambiguous_function', `ambiguous function name: ${requested}; qualify with namespace`)
      }
      const matched = matches[0]
      if (matched === undefined) {
        throw new ScopeError('scope.function_not_found', `function not found in analysis: ${requested}`)
      }
      normalizedFunction = matched.namespace ? `${matched.namespace}.${matched.localName}` : matched.localName
      signature = formatSignature(matched)
    }
    const lockDigest = await workspaceLockDigest(input.workspace)
    const nowIso = new Date().toISOString()
    const stepId = `step-${Date.now()}-${randomBytes(4).toString('hex')}`
    const record: ScopedStepRecord = {
      schema: SCOPED_STEP_SCHEMA,
      schema_version: 1,
      step_id: stepId,
      session_id: sessionId,
      rule_version: ruleVersion,
      created_at: nowIso,
      updated_at: nowIso,
      workspace: input.workspace,
      document: input.checked.relativePath,
      document_digest: input.checked.sourceDigest,
      action: input.action,
      function_name: normalizedFunction,
      signature,
      analysis_digest: input.checked.analysis.digest,
      environment_id: input.environmentId,
      lock_digest: lockDigest,
      mode: input.mode,
      grants: input.grants,
      budget: { max_runs: maxRuns, runs_used: 0, max_run_ms: maxRunMs },
      status: 'active',
      cancel_reason: null,
      runs: [],
    }
    await mkdir(this.#dir, { recursive: true, mode: 0o700 })
    await writeJsonAtomic(this.#pathOf(stepId), record)
    return record
  }

  /** Read one scoped step by id. */
  async read(stepId: string): Promise<ScopedStepRecord | null> {
    const raw = await readJson<ScopedStepRecord>(this.#pathOf(stepId))
    if (raw === undefined || raw.schema !== SCOPED_STEP_SCHEMA || raw.schema_version !== 1) return null
    return raw
  }

  /** List persisted scoped steps newest first. */
  async list(options: { readonly sessionId?: string | undefined; readonly limit?: number | undefined } = {}): Promise<ScopedStepRecord[]> {
    const entries = await readdir(this.#dir).catch(() => [] as string[])
    const records: ScopedStepRecord[] = []
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue
      const parsed = await readJson<ScopedStepRecord>(join(this.#dir, entry))
      if (parsed === undefined || parsed.schema !== SCOPED_STEP_SCHEMA || parsed.schema_version !== 1) continue
      if (options.sessionId !== undefined && parsed.session_id !== options.sessionId) continue
      records.push(parsed)
    }
    records.sort((left, right) => right.created_at.localeCompare(left.created_at, 'en'))
    return records.slice(0, options.limit ?? 50)
  }

  /**
   * Verify a proposed execution matches the bound scope, is still active,
   * has remaining budget, and neither source nor `marqdo.lock` changed.
   */
  async assertExecutionAllowed(
    step: ScopedStepRecord,
    request: {
      readonly document?: string | undefined
      readonly action?: 'run' | 'call' | undefined
      readonly functionName?: string | undefined
      readonly mode?: SandboxMode | undefined
      readonly grants?: Grants | undefined
    } = {},
  ): Promise<void> {
    if (step.status !== 'active') {
      throw new ScopeError('scope.closed', `scoped step ${step.step_id} is ${step.status}`)
    }
    if (step.budget.runs_used >= step.budget.max_runs) {
      throw new ScopeError('scope.budget_exhausted', `scoped step ${step.step_id} exhausted max_runs=${step.budget.max_runs}`)
    }
    if (request.document !== undefined && request.document !== step.document) {
      throw new ScopeError('scope.target_mismatch', `scope is bound to ${step.document}, refusing ${request.document}`)
    }
    if (request.action !== undefined && request.action !== step.action) {
      throw new ScopeError('scope.target_mismatch', `scope is bound to action=${step.action}, refusing ${request.action}`)
    }
    if (request.functionName !== undefined && request.functionName !== step.function_name) {
      throw new ScopeError('scope.target_mismatch', `scope is bound to function=${String(step.function_name)}, refusing ${request.functionName}`)
    }
    if (request.mode !== undefined && modeRank(request.mode) > modeRank(step.mode)) {
      throw new ScopeError('scope.grant_exceeded', `requested mode=${request.mode} exceeds bound mode=${step.mode}`)
    }
    if (request.grants !== undefined && !grantsWithinBound(request.grants, step.grants)) {
      throw new ScopeError('scope.grant_exceeded', 'requested grants exceed the bound scope grants')
    }
    const absolute = await resolveDocument(step.workspace, step.document)
    const currentDigest = await digestFile(absolute)
    if (currentDigest !== step.document_digest) {
      throw new ScopeError('scope.stale_source', `document ${step.document} changed since scope binding; re-check and re-approve`)
    }
    const currentLock = await workspaceLockDigest(step.workspace)
    if (currentLock !== step.lock_digest) {
      throw new ScopeError('scope.stale_lock', 'project marqdo.lock changed since scope binding; re-check and re-approve')
    }
  }

  /** Record one completed/failed execution under the scope and advance budget. */
  async recordRun(stepId: string, run: ScopedStepRunRef): Promise<ScopedStepRecord> {
    const step = await this.read(stepId)
    if (step === null) throw new ScopeError('scope.not_found', `unknown scoped step: ${stepId}`)
    const runsUsed = step.budget.runs_used + 1
    const nextStatus: ScopedStepStatus = step.status === 'active' && runsUsed >= step.budget.max_runs
      ? 'exhausted'
      : step.status
    const updated: ScopedStepRecord = {
      ...step,
      updated_at: new Date().toISOString(),
      budget: { ...step.budget, runs_used: runsUsed },
      status: nextStatus,
      runs: [...step.runs, run],
    }
    await writeJsonAtomic(this.#pathOf(stepId), updated)
    return updated
  }

  /** Explicitly cancel or complete a scoped step (exit control). */
  async close(stepId: string, status: 'completed' | 'cancelled', reason?: string): Promise<ScopedStepRecord> {
    const step = await this.read(stepId)
    if (step === null) throw new ScopeError('scope.not_found', `unknown scoped step: ${stepId}`)
    const updated: ScopedStepRecord = {
      ...step,
      updated_at: new Date().toISOString(),
      status,
      cancel_reason: status === 'cancelled' ? (reason ?? 'cancelled by user') : null,
    }
    await writeJsonAtomic(this.#pathOf(stepId), updated)
    return updated
  }
}
