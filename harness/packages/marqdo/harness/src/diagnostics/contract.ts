/**
 * Diagnostics contract shared by the capturing services.
 *
 * Bootstrap, distribution updates, the Web request handler and knowledge import
 * report failures through this narrow interface. The report store owns
 * redaction and persistence; callers only provide a stable code, the phase and
 * bounded details. Issue routing follows the ecosystem responsibility table, so
 * a failure is filed against the component that owns the contract, not the
 * surface that displayed it.
 *
 * @module @marqdo/mqdh-harness/diagnostics/contract
 */

/** Product area that owns a failure. */
export type DiagnosticArea =
  | 'app'
  | 'bootstrap'
  | 'network'
  | 'update'
  | 'web'
  | 'ecosystem'
  | 'cli'
  | 'stdlib'
  | 'ext'
  | 'knowledge'
  | 'view'
  | 'lint'
  | 'prove'

/** One captured failure. */
export interface DiagnosticCapture {
  /** Stable code such as `bootstrap.digest_mismatch`. */
  readonly code: string
  /** Owning product area. */
  readonly area: DiagnosticArea
  /** Operation phase (`bootstrap`, `update`, `knowledge-import`, ...). */
  readonly phase: string
  /** Short user-facing message; must not contain secrets. */
  readonly message: string
  /** Component identity for stdlib/extension routing (`std-data`, `ext-web`). */
  readonly subject?: { readonly kind: 'stdlib' | 'ext'; readonly id: string } | undefined
  /** Bounded structured details; redaction runs before persistence. */
  readonly detail?: Record<string, unknown>
  /** Original error, used only for the local cause chain. */
  readonly cause?: unknown
}

/** Result of persisting one report. */
export interface DiagnosticReportRef {
  readonly report_id: string
  readonly fingerprint: string
  readonly duplicate_of: string | null
  readonly occurrences: number
  /** False when the local report could not be written (in-memory fallback). */
  readonly persisted: boolean
}

/** Sink implemented by the report store. */
export interface DiagnosticsSink {
  capture(input: DiagnosticCapture): Promise<DiagnosticReportRef>
}

/** Responsibility routing for an area. */
export const DIAGNOSTIC_RESPONSIBILITY: Readonly<Record<DiagnosticArea, { readonly repository: string; readonly label: string }>> = {
  app: { repository: 'cflmy/marqdo-app-harness', label: 'application' },
  bootstrap: { repository: 'cflmy/marqdo-app-harness', label: 'first-run bootstrap' },
  network: { repository: 'cflmy/marqdo-app-harness', label: 'network egress' },
  update: { repository: 'cflmy/marqdo-app-harness', label: 'application update' },
  web: { repository: 'cflmy/marqdo-app-harness', label: 'workbench' },
  ecosystem: { repository: 'cflmy/marqdo-app-harness', label: 'ecosystem management' },
  cli: { repository: 'cflmy/marqdo-cli', label: 'CLI runtime and protocols' },
  stdlib: { repository: 'cflmy/marqdo', label: 'standard library (governance)' },
  ext: { repository: 'cflmy/marqdo', label: 'extension (governance)' },
  knowledge: { repository: 'cflmy/marqdo-knowledge', label: 'knowledge tool' },
  view: { repository: 'cflmy/marqdo-view', label: 'view tool' },
  lint: { repository: 'cflmy/marqdo-lint', label: 'lint tool' },
  prove: { repository: 'cflmy/marqdo-prove', label: 'prove tool' },
}

/** Suggested target repository for a captured area and optional component. */
export function repositoryForArea(
  area: DiagnosticArea,
  subject?: { readonly kind: 'stdlib' | 'ext'; readonly id: string } | undefined,
): string {
  if (subject !== undefined) {
    const id = subject.id.replace(/^(std|ext)-/, '')
    if (!/^[a-z0-9]+$/.test(id)) return DIAGNOSTIC_RESPONSIBILITY[area].repository
    if (subject.kind === 'stdlib' && area === 'stdlib') return `cflmy/marqdo-std-${id}`
    if (subject.kind === 'ext' && area === 'ext') return `cflmy/marqdo-ext-${id}`
  }
  return DIAGNOSTIC_RESPONSIBILITY[area].repository
}
