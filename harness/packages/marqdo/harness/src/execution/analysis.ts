/**
 * Typed view over Marqdo Analysis revision 3.
 *
 * Only fields the Harness actually consumes are modelled; unknown fields stay
 * available as `raw`. Function identity, signature, effects and spans are the
 * facts `marqdo_find`/`marqdo_check` expose, and they never grant execution.
 *
 * @module @marqdo/mqdh-harness/execution/analysis
 */

/** A stable half-open byte span in the source document. */
export interface SourceSpan {
  readonly start: number
  readonly end: number
}

/** One declared or inferred parameter. */
export interface AnalysisParameter {
  readonly name: string
  readonly required: boolean
  readonly type: string | null
  readonly default: unknown
}

/** One function in one module. */
export interface AnalysisFunction {
  readonly id: string
  readonly moduleId: string
  readonly localName: string
  readonly namespace: string | null
  readonly signatureKind: string
  readonly parameters: readonly AnalysisParameter[]
  readonly effects: readonly string[]
  readonly span: SourceSpan | null
  readonly headingSpan: SourceSpan | null
}

/** One diagnostic from static checking. */
export interface AnalysisDiagnostic {
  readonly severity: string
  readonly code: string
  readonly message: string
  readonly relativePath: string | null
  readonly line: number | null
  readonly column: number | null
  readonly span: SourceSpan | null
}

/** Parsed Analysis projection. */
export interface AnalysisView {
  readonly schema: string
  readonly schemaVersion: number
  readonly digest: string
  readonly modules: readonly AnalysisModule[]
  readonly diagnostics: readonly AnalysisDiagnostic[]
  readonly functions: readonly AnalysisFunction[]
  readonly raw: unknown
}

/** One analysis module. */
export interface AnalysisModule {
  readonly id: string
  readonly relativePath: string
  readonly sourceDigest: string
  readonly units: readonly { id: string; kind: string; name: string; mode: string; span: SourceSpan | null }[]
}

/** Reject an Analysis document that is not the current revision. */
export function parseAnalysis(raw: unknown, digest: string): AnalysisView {
  if (typeof raw !== 'object' || raw === null) throw new Error('Analysis is not an object')
  const document = raw as Record<string, unknown>
  if (document.schema !== 'marqdo.analysis') throw new Error(`unexpected Analysis schema: ${String(document.schema)}`)
  if (document.schema_version !== 3) throw new Error(`unsupported Analysis revision: ${String(document.schema_version)}`)
  const modulesRaw = Array.isArray(document.modules) ? document.modules : []
  const modules: AnalysisModule[] = []
  const functions: AnalysisFunction[] = []
  for (const item of modulesRaw) {
    if (typeof item !== 'object' || item === null) continue
    const module = item as Record<string, unknown>
    const moduleId = typeof module.id === 'string' ? module.id : ''
    const relativePath = typeof module.relative_path === 'string' ? module.relative_path : ''
    const sourceDigest = typeof module.source_digest === 'string' ? module.source_digest : ''
    const units = Array.isArray(module.units) ? module.units.map((unit) => {
      const record = (unit ?? {}) as Record<string, unknown>
      return {
        id: typeof record.id === 'string' ? record.id : '',
        kind: typeof record.kind === 'string' ? record.kind : '',
        name: typeof record.name === 'string' ? record.name : '',
        mode: typeof record.mode === 'string' ? record.mode : '',
        span: spanOf(record.span),
      }
    }) : []
    modules.push({ id: moduleId, relativePath, sourceDigest, units })
    const list = Array.isArray(module.functions) ? module.functions : []
    for (const fn of list) {
      if (typeof fn !== 'object' || fn === null) continue
      const record = fn as Record<string, unknown>
      const signature = (record.signature ?? {}) as Record<string, unknown>
      const paramsRaw = Array.isArray(signature.params) ? signature.params : []
      const parameters = paramsRaw.map((param) => {
        const entry = (param ?? {}) as Record<string, unknown>
        return {
          name: typeof entry.name === 'string' ? entry.name : '',
          required: entry.required === true,
          type: typeof entry.type === 'string' ? entry.type : null,
          default: entry.default ?? null,
        }
      })
      const effects = Array.isArray(record.effects) ? record.effects.filter((e): e is string => typeof e === 'string') : []
      functions.push({
        id: typeof record.id === 'string' ? record.id : '',
        moduleId,
        localName: typeof record.local_name === 'string' ? record.local_name : '',
        namespace: typeof record.namespace === 'string' ? record.namespace : null,
        signatureKind: typeof signature.kind === 'string' ? signature.kind : 'unknown',
        parameters,
        effects,
        span: spanOf(record.span),
        headingSpan: spanOf(record.heading_span),
      })
    }
  }
  const diagnosticsRaw = Array.isArray(document.diagnostics) ? document.diagnostics : []
  const diagnostics = diagnosticsRaw.map((item) => {
    const record = (item ?? {}) as Record<string, unknown>
    return {
      severity: typeof record.severity === 'string' ? record.severity : 'error',
      code: typeof record.code === 'string' ? record.code : 'unknown',
      message: typeof record.message === 'string' ? record.message : '',
      relativePath: typeof record.relative_path === 'string' ? record.relative_path : null,
      line: typeof record.line === 'number' ? record.line : null,
      column: typeof record.column === 'number' ? record.column : null,
      span: spanOf(record.span),
    }
  })
  return { schema: 'marqdo.analysis', schemaVersion: 3, digest, modules, diagnostics, functions, raw }
}

/** Read a span from an unknown record. */
function spanOf(value: unknown): SourceSpan | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.start !== 'number' || typeof record.end !== 'number') return null
  return { start: record.start, end: record.end }
}

/** Render a function signature for models and the Web UI. */
export function formatSignature(fn: AnalysisFunction): string {
  const name = fn.namespace ? `${fn.namespace}.${fn.localName}` : fn.localName
  const params = fn.parameters.map(p => (p.type ? `${p.name}: ${p.type}` : p.name))
  return `${name}(${params.join(', ')})`
}
