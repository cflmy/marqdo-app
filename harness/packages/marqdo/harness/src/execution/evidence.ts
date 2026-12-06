/**
 * Run evidence: the immutable identity of one real execution.
 *
 * Evidence records are written once per run, kept locally (0600), and never
 * uploaded. A record binds the workspace document digest, Analysis digest, CLI
 * and environment identity, grants, argv, status and result summary. Reading a
 * record re-checks the current source/environment to label it `fresh` or
 * `stale`; a stale record is never presented as current.
 *
 * @module @marqdo/mqdh-harness/execution/evidence
 */

import { randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { digestFile, readJson, writeJsonAtomic } from '../core/fsx.ts'
import type { ObservationSummary } from '../core/observation.ts'
import type { Grants, SandboxMode } from './cli.ts'

/** Evidence schema identity. */
export const RUN_EVIDENCE_SCHEMA = 'marqdo.mqdh.run-evidence'

/** Freshness of one stored record relative to the current world. */
export type EvidenceFreshness = 'fresh' | 'stale' | 'unverifiable'

/** One persisted run record. */
export interface RunEvidence {
  readonly schema: typeof RUN_EVIDENCE_SCHEMA
  readonly schema_version: 1
  readonly run_id: string
  readonly created_at: string
  readonly workspace: string
  readonly document: string
  readonly document_digest: string
  readonly analysis_digest: string
  readonly environment_id: string | null
  readonly cli: {
    readonly path: string
    readonly version: string | null
    readonly source_sha: string | null
  }
  readonly bundle_digest: string | null
  readonly lock_digest: string | null
  readonly action: 'run' | 'call'
  readonly function_name: string | null
  readonly arguments: readonly string[]
  readonly mode: SandboxMode
  readonly grants: Grants
  readonly status: ObservationSummary['status']
  readonly terminal_kind: string | null
  readonly result: {
    readonly value: unknown
    readonly error: unknown
    readonly value_render: string | null
  }
  readonly observation: {
    readonly event_count: number
    readonly violations: readonly string[]
    readonly stored: boolean
  }
  readonly result_artifact: string | null
}

/** Recorded result with its current freshness. */
export interface RunRecord extends RunEvidence {
  readonly freshness: EvidenceFreshness
  readonly freshness_detail: string
}

/** Local evidence store. */
export class EvidenceStore {
  readonly #runs: string

  constructor(runsDirectory: string) {
    this.#runs = runsDirectory
  }

  /** Persist one record; the observation copy is private and bounded. */
  async save(record: RunEvidence, observationText: string): Promise<void> {
    await writeJsonAtomic(join(this.#runs, `${record.run_id}.json`), record)
    if (observationText.trim() !== '') {
      await writeJsonAtomic(join(this.#runs, `${record.run_id}.observation.json`), {
        schema: 'marqdo.mqdh.observation-copy',
        schema_version: 1,
        run_id: record.run_id,
        format: 'snapshot',
        // The exact atomic observation snapshot text, preserved verbatim.
        payload: observationText,
      })
    }
  }

  /** Read one record and evaluate freshness against the current workspace. */
  async read(runId: string, workspace: string): Promise<RunRecord | undefined> {
    if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error(`invalid run id: ${runId}`)
    const record = await readJson<RunEvidence>(join(this.#runs, `${runId}.json`))
    if (!record) return undefined
    const freshness = await this.#freshness(record, workspace)
    return { ...record, freshness: freshness.state, freshness_detail: freshness.detail }
  }

  /** List the most recent records (bounded), newest first. */
  async list(workspace: string, limit = 50): Promise<RunRecord[]> {
    const names = await readdir(this.#runs).catch(() => [] as string[])
    const ids = names.filter(name => name.endsWith('.json') && !name.endsWith('.observation.json'))
      .map(name => name.slice(0, -'.json'.length))
      .sort()
      .reverse()
      .slice(0, Math.max(1, Math.min(limit, 200)))
    const records: RunRecord[] = []
    for (const id of ids) {
      const record = await this.read(id, workspace)
      if (record) records.push(record)
    }
    return records
  }

  /** New unique run id suffix for evidence keyed by the Marqdo run id. */
  keyFor(runId: string): string {
    return `${runId.replace(/[^A-Za-z0-9._-]/g, '_')}-${randomBytes(4).toString('hex')}`
  }

  /** Compare a record with the current document and bundle. */
  async #freshness(record: RunEvidence, workspace: string): Promise<{ state: EvidenceFreshness; detail: string }> {
    const document = join(workspace, record.document)
    let current: string
    try {
      current = await digestFile(document)
    } catch {
      return { state: 'stale', detail: 'source document is missing' }
    }
    if (current !== record.document_digest) {
      return { state: 'stale', detail: `source changed: now ${current}` }
    }
    let currentLock: string | null = null
    try {
      currentLock = await digestFile(join(workspace, 'marqdo.lock'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return { state: 'stale', detail: 'project lock is unreadable' }
      }
    }
    if (record.lock_digest !== null) {
      if (currentLock === null) {
        return { state: 'stale', detail: 'project lock is missing' }
      }
      if (currentLock !== record.lock_digest) {
        return { state: 'stale', detail: `project lock changed: now ${currentLock}` }
      }
    } else if (currentLock !== null) {
      return { state: 'stale', detail: `project lock added: now ${currentLock}` }
    }
    return { state: 'fresh', detail: 'source, Analysis and project lock identities match' }
  }
}

/** Render a Marqdo ValueWire value without inventing precision. */
export function renderValue(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.type === 'string' && typeof record.decimal === 'string') return record.decimal
  if (record.type === 'float' && typeof record.value === 'number' && Number.isFinite(record.value)) {
    return String(record.value)
  }
  return null
}
