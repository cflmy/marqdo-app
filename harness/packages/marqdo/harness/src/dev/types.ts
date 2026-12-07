/**
 * Types for Marqdo ecosystem component development (`tool` / `std` / `ext` / `app`).
 *
 * @module @marqdo/mqdh-harness/dev/types
 */

/** Supported Marqdo ecosystem component categories. */
export type ComponentKind = 'tool' | 'std' | 'ext' | 'app'

/** Severity of one compliance finding. */
export type ComplianceSeverity = 'error' | 'warning' | 'info'

/** Outcome status matching Marqdo evidence discipline. */
export type ComplianceStatus = 'PASS' | 'FAIL' | 'UNVERIFIED'

/** One structured compliance diagnostic with actionable remediation. */
export interface ComplianceFinding {
  readonly code: string
  readonly severity: ComplianceSeverity
  readonly rule: string
  readonly message: string
  readonly path?: string | undefined
  readonly line?: number | undefined
  readonly remediation: string
}

/** Static discovery summary for a workspace component directory. */
export interface ComponentInspection {
  readonly root: string
  readonly relativeRoot: string
  readonly detectedKind: ComponentKind | 'unknown'
  readonly detectionReason: string
  readonly manifests: readonly string[]
  readonly hasReadme: boolean
  readonly hasAgents: boolean
  readonly hasConventionMarker: boolean
  readonly entrypoints: readonly string[]
  readonly positiveExamples: readonly string[]
  readonly negativeExamples: readonly string[]
  readonly workspaceSha: string | null
}

/** Result of checking one `.mq.md` example through the active Marqdo CLI. */
export interface ExampleCheckResult {
  readonly relativePath: string
  readonly expected: 'pass' | 'fail'
  readonly status: ComplianceStatus
  readonly exitCode: number | null
  readonly analysisDigest: string | null
  readonly errorCount: number
  readonly detail: string
}

/** Complete static and CLI-backed compliance report for one component. */
export interface ComplianceReport {
  readonly schema: 'marqdo.mqdh.dev-compliance'
  readonly schema_version: 1
  readonly component_kind: ComponentKind | 'unknown'
  readonly root: string
  readonly relative_root: string
  readonly status: ComplianceStatus
  readonly checked_at: string
  readonly workspace_sha: string | null
  readonly cli: {
    readonly available: boolean
    readonly version: string | null
    readonly bin_digest: string | null
  }
  readonly inspection: ComponentInspection
  readonly findings: readonly ComplianceFinding[]
  readonly examples: {
    readonly positive: readonly ExampleCheckResult[]
    readonly negative: readonly ExampleCheckResult[]
  }
  readonly unverified: readonly string[]
  readonly summary: {
    readonly errors: number
    readonly warnings: number
    readonly info: number
  }
}

/** Request to generate a minimal runnable ecosystem component scaffold. */
export interface ScaffoldRequest {
  readonly kind: ComponentKind
  readonly name: string
  /** Workspace-relative destination directory; defaults to `<name>`. */
  readonly directory?: string | undefined
  readonly description?: string | undefined
  /** Domain name for `ext` components (defaults to `web`). */
  readonly domain?: string | undefined
}

/** Result of scaffolding one component inside the workspace. */
export interface ScaffoldResult {
  readonly schema: 'marqdo.mqdh.dev-scaffold'
  readonly schema_version: 1
  readonly kind: ComponentKind
  readonly name: string
  readonly relative_root: string
  readonly files: readonly string[]
}

/** One executed command recorded in verification evidence. */
export interface EvidenceCommandRecord {
  readonly label: string
  readonly command: readonly string[]
  readonly cwd: string
  readonly exit_code: number | null
  readonly status: ComplianceStatus
  readonly summary: string
}

/** Structured verification evidence ready for Gitea Issue/PR delivery. */
export interface VerificationEvidence {
  readonly schema: 'marqdo.mqdh.dev-evidence'
  readonly schema_version: 1
  readonly component_kind: ComponentKind | 'unknown'
  readonly relative_root: string
  readonly status: ComplianceStatus
  readonly generated_at: string
  readonly workspace_sha: string | null
  readonly cli: {
    readonly available: boolean
    readonly version: string | null
    readonly bin_digest: string | null
  }
  readonly commands: readonly EvidenceCommandRecord[]
  readonly compliance: ComplianceReport
  readonly unverified: readonly string[]
  readonly markdown: string
}
