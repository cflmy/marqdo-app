/**
 * Marqdo Observation revision 1 validation.
 *
 * The CLI exposes the same run in two physical forms: a JSONL event stream on
 * stdout (`--output jsonl`) and an atomic snapshot file
 * (`--observation-file`). Both carry the schema identity, one run id,
 * contiguous `seq`, one terminal event and the Analysis digest that authorised
 * the run. EOF/truncation without a terminal is `incomplete`, never success.
 *
 * @module @marqdo/mqdh-harness/core/observation
 */

/** Terminal status derived from the event stream. */
export type ObservationStatus = 'completed' | 'failed' | 'rejected' | 'incomplete'

/** One validated observation event. */
export interface ObservationEvent {
  readonly seq: number
  readonly kind: string
  readonly payload: Record<string, unknown>
  readonly runId: string
}

/** Result of validating one run's observation. */
export interface ObservationSummary {
  readonly status: ObservationStatus
  readonly runId: string | undefined
  readonly analysisDigest: string | undefined
  /** Lossless value from `run.completed.payload.value`. */
  readonly value: unknown
  /** Failure/rejection detail for non-completed terminals. */
  readonly error: unknown
  readonly eventCount: number
  readonly terminalKind: string | undefined
  readonly violations: string[]
  readonly limits: Record<string, unknown> | undefined
  /** Physical form that was validated. */
  readonly source: 'jsonl' | 'snapshot'
}

const TERMINALS = new Set(['run.completed', 'run.failed', 'run.rejected'])

/** One event object from either physical form. */
interface RawEvent {
  seq?: unknown
  kind?: unknown
  payload?: unknown
  run_id?: unknown
  schema?: unknown
  schema_version?: unknown
}

/** Parse one event object and enforce the shared envelope fields. */
function eventOf(raw: unknown, label: string): ObservationEvent {
  if (typeof raw !== 'object' || raw === null) throw new Error(`${label} is not an object`)
  const row = raw as RawEvent
  if (row.schema !== 'marqdo.observation') throw new Error(`${label} has schema ${String(row.schema)}`)
  if (row.schema_version !== undefined) {
    throw new Error(`${label} uses a versioned contract; regenerate it with the current marqdo CLI`)
  }
  if (typeof row.run_id !== 'string' || row.run_id === '') throw new Error(`${label} has no run_id`)
  if (typeof row.seq !== 'number' || !Number.isInteger(row.seq)) throw new Error(`${label} has no integer seq`)
  if (typeof row.kind !== 'string' || row.kind === '') throw new Error(`${label} has no kind`)
  return {
    seq: row.seq,
    kind: row.kind,
    payload: (typeof row.payload === 'object' && row.payload !== null ? row.payload : {}) as Record<string, unknown>,
    runId: row.run_id,
  }
}

/** Read the JSONL event stream. */
function parseJsonl(text: string): ObservationEvent[] {
  const events: ObservationEvent[] = []
  const lines = text.split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      throw new Error(`observation line ${index + 1} is not JSON`)
    }
    events.push(eventOf(record, `observation line ${index + 1}`))
  }
  return events
}

/** A parsed observation snapshot file. */
interface Snapshot {
  readonly events: ObservationEvent[]
  readonly run: { readonly id: string; readonly analysisDigest: string; readonly status: string }
  readonly limits: Record<string, unknown> | undefined
}

/** Read the atomic `--observation-file` snapshot. */
function parseSnapshot(text: string): Snapshot {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('observation file is not JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('observation file is not an object')
  const record = parsed as Record<string, unknown>
  if (record.schema !== 'marqdo.observation') {
    throw new Error('observation file has an unsupported envelope')
  }
  if (record.schema_version !== undefined) {
    throw new Error('observation file uses a versioned contract; regenerate it with the current marqdo CLI')
  }
  if (!Array.isArray(record.events)) throw new Error('observation file has no events array')
  const events = record.events.map((event, index) => eventOf(event, `snapshot event ${index}`))
  const run = record.run
  if (typeof run !== 'object' || run === null) throw new Error('observation file has no run summary')
  const summary = run as Record<string, unknown>
  const source = summary.source
  const analysisDigest = typeof source === 'object' && source !== null
    ? (source as Record<string, unknown>).analysis_digest
    : undefined
  return {
    events,
    run: {
      id: typeof summary.id === 'string' ? summary.id : '',
      analysisDigest: typeof analysisDigest === 'string' ? analysisDigest : '',
      status: typeof summary.status === 'string' ? summary.status : '',
    },
    limits: (events[0]?.payload.limits as Record<string, unknown> | undefined) ?? undefined,
  }
}

/** Map the snapshot run status to the event-derived status. */
function mapRunStatus(status: string): ObservationStatus {
  if (status === 'ok') return 'completed'
  if (status === 'error' || status === 'failed') return 'failed'
  if (status === 'rejected') return 'rejected'
  return 'incomplete'
}

/** Validate an ordered event list plus the authoritative run summary. */
function summarize(
  events: ObservationEvent[],
  expectedAnalysisDigest: string | undefined,
  source: 'jsonl' | 'snapshot',
  runSummary?: Snapshot['run'],
): ObservationSummary {
  const violations: string[] = []
  const runId = events[0]?.runId
  for (const [index, event] of events.entries()) {
    if (event.runId !== runId) violations.push(`event ${index} changed run_id`)
    if (event.seq !== index) violations.push(`event ${index} has seq ${event.seq} (expected ${index})`)
  }
  if (events.length === 0) violations.push('observation stream is empty')
  if (events[0]?.kind !== 'stream.opened') violations.push('first event must be stream.opened')
  if (events[1]?.kind !== 'run.started') violations.push('second event must be run.started')
  let analysisDigest: string | undefined
  const started = events.find(event => event.kind === 'run.started')
  if (started) {
    const sourceRecord = started.payload.source
    if (typeof sourceRecord === 'object' && sourceRecord !== null) {
      const digest = (sourceRecord as Record<string, unknown>).analysis_digest
      if (typeof digest === 'string') analysisDigest = digest
    }
    if (!analysisDigest) violations.push('run.started carries no analysis_digest')
  }
  const terminals = events.filter(event => TERMINALS.has(event.kind))
  if (terminals.length === 0) violations.push('missing terminal event')
  if (terminals.length > 1) violations.push(`duplicate terminal events: ${terminals.map(event => event.kind).join(', ')}`)
  const last = events[events.length - 1]
  if (last && !TERMINALS.has(last.kind)) violations.push('stream is truncated: terminal event is not last')
  let status: ObservationStatus = 'incomplete'
  let value: unknown
  let error: unknown
  if (terminals.length === 1 && last !== undefined && last === terminals[0]) {
    if (last.kind === 'run.completed') {
      status = 'completed'
      value = last.payload.value
    } else if (last.kind === 'run.failed') {
      status = 'failed'
      error = last.payload.error ?? last.payload
    } else {
      status = 'rejected'
      error = last.payload.error ?? last.payload
    }
  }
  if (runSummary) {
    if (runSummary.id !== runId) violations.push(`snapshot run id ${runSummary.id} does not match events`)
    if (runSummary.status !== '' && mapRunStatus(runSummary.status) !== status) {
      violations.push(`snapshot run status ${runSummary.status} contradicts terminal ${last?.kind ?? 'none'}`)
    }
    if (runSummary.analysisDigest && analysisDigest && runSummary.analysisDigest !== analysisDigest) {
      violations.push('snapshot Analysis digest contradicts run.started')
    }
    if (runSummary.analysisDigest) analysisDigest = runSummary.analysisDigest
  }
  if (expectedAnalysisDigest !== undefined) {
    if (analysisDigest === undefined) violations.push('cannot bind run to Analysis')
    else if (analysisDigest !== expectedAnalysisDigest) {
      violations.push(`Analysis digest mismatch: run=${analysisDigest} expected=${expectedAnalysisDigest}`)
    }
  }
  if (violations.length > 0) {
    if (status === 'completed') status = 'incomplete'
    value = undefined
  }
  return {
    status, runId, analysisDigest, value, error,
    eventCount: events.length,
    terminalKind: terminals[0]?.kind,
    violations,
    limits: events[0]?.payload.limits as Record<string, unknown> | undefined,
    source,
  }
}

/**
 * Validate the stdout JSONL stream.
 * @param text - captured stdout.
 * @param expectedAnalysisDigest - Analysis digest that authorised the run.
 */
export function validateObservation(text: string, expectedAnalysisDigest?: string): ObservationSummary {
  try {
    return summarize(parseJsonl(text), expectedAnalysisDigest, 'jsonl')
  } catch (error) {
    return {
      status: 'incomplete', runId: undefined, analysisDigest: undefined, value: undefined,
      error: undefined, eventCount: 0, terminalKind: undefined,
      violations: [error instanceof Error ? error.message : String(error)], limits: undefined, source: 'jsonl',
    }
  }
}

/**
 * Validate the atomic observation snapshot file.
 * @param text - snapshot JSON.
 * @param expectedAnalysisDigest - Analysis digest that authorised the run.
 */
export function validateSnapshot(text: string, expectedAnalysisDigest?: string): ObservationSummary {
  try {
    const snapshot = parseSnapshot(text)
    const summary = summarize(snapshot.events, expectedAnalysisDigest, 'snapshot', snapshot.run)
    return { ...summary, limits: summary.limits ?? snapshot.limits }
  } catch (error) {
    return {
      status: 'incomplete', runId: undefined, analysisDigest: undefined, value: undefined,
      error: undefined, eventCount: 0, terminalKind: undefined,
      violations: [error instanceof Error ? error.message : String(error)], limits: undefined, source: 'snapshot',
    }
  }
}

/** One-line human summary for tool output. */
export function summarizeObservation(summary: ObservationSummary): string {
  const parts = [`status=${summary.status}`, `events=${summary.eventCount}`, `source=${summary.source}`]
  if (summary.runId) parts.push(`run_id=${summary.runId}`)
  if (summary.terminalKind) parts.push(`terminal=${summary.terminalKind}`)
  if (summary.violations.length > 0) parts.push(`violations=${summary.violations.length}`)
  return parts.join(' ')
}
