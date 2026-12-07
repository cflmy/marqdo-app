/**
 * Ecosystem component development service mounted on `MdhRuntime`.
 *
 * Keeps component inspection, compliance checking, scaffolding, and structured
 * evidence generation decoupled behind minimal `workspace()` and `cli()` hooks.
 *
 * @module @marqdo/mqdh-harness/dev/service
 */

import { checkComponentCompliance, inspectComponent } from './inspect.ts'
import { scaffoldComponent } from './scaffold.ts'
import type { MarqdoCli } from '../execution/cli.ts'
import type {
  ComplianceReport,
  ComplianceStatus,
  ComponentInspection,
  ComponentKind,
  EvidenceCommandRecord,
  ScaffoldRequest,
  ScaffoldResult,
  VerificationEvidence,
} from './types.ts'

/** Dependencies injected by `MdhRuntime`. */
export interface DevWorkbenchDeps {
  readonly workspace: () => string
  readonly cli: () => Promise<MarqdoCli | undefined>
}

/** Render a concise Markdown evidence summary suitable for Issue/PR comments. */
function renderEvidenceMarkdown(evidence: Omit<VerificationEvidence, 'markdown'>): string {
  const lines: string[] = [
    `### Component Verification Evidence (\`${evidence.component_kind}\` · \`${evidence.relative_root}\`)`,
    `- **Status**: \`${evidence.status}\``,
    `- **Workspace SHA**: \`${evidence.workspace_sha ?? 'UNVERIFIED (not a git checkout)'}\``,
    `- **CLI**: ${evidence.cli.available ? `\`${evidence.cli.version ?? 'unknown'}\` (sha256 \`${evidence.cli.bin_digest ?? 'unknown'}\`)` : '`UNVERIFIED (no active CLI)`'}`,
    `- **Findings**: ${String(evidence.compliance.summary.errors)} error(s), ${String(evidence.compliance.summary.warnings)} warning(s)`,
  ]
  if (evidence.commands.length > 0) {
    lines.push('', '#### Commands')
    for (const cmd of evidence.commands) {
      lines.push(`- \`${cmd.command.join(' ')}\` → exit \`${cmd.exit_code === null ? 'n/a' : String(cmd.exit_code)}\` [\`${cmd.status}\`] (${cmd.summary})`)
    }
  }
  if (evidence.compliance.findings.length > 0) {
    lines.push('', '#### Compliance Findings')
    for (const finding of evidence.compliance.findings) {
      const loc = finding.path ? ` (${finding.path}${finding.line ? `:${String(finding.line)}` : ''})` : ''
      lines.push(`- [${finding.severity}] \`${finding.code}\`${loc}: ${finding.message} — ${finding.remediation}`)
    }
  }
  if (evidence.unverified.length > 0) {
    lines.push('', '#### Unverified')
    for (const item of evidence.unverified) lines.push(`- ${item}`)
  }
  return `${lines.join('\n')}\n`
}

/** Unified ecosystem component development service for CLI, Agent Tools, and `/mqdh`. */
export class DevWorkbenchService {
  readonly #deps: DevWorkbenchDeps

  constructor(deps: DevWorkbenchDeps) {
    this.#deps = deps
  }

  /** Detect component type and layout statically without executing anything. */
  async inspect(relativeDir?: string, kind?: ComponentKind): Promise<ComponentInspection> {
    return await inspectComponent(this.#deps.workspace(), relativeDir, kind)
  }

  /** Run fail-closed static compliance audit and optional real CLI `.mq.md` checks. */
  async check(options: {
    readonly relativeDir?: string | undefined
    readonly kind?: ComponentKind | undefined
    readonly runCliChecks?: boolean | undefined
  } = {}): Promise<ComplianceReport> {
    return await checkComponentCompliance({
      workspace: this.#deps.workspace(),
      relativeDir: options.relativeDir,
      kind: options.kind,
      cli: this.#deps.cli,
      runCliChecks: options.runCliChecks,
    })
  }

  /** Generate a deterministic offline minimal runnable component inside the workspace. */
  async scaffold(request: ScaffoldRequest): Promise<ScaffoldResult> {
    return await scaffoldComponent(this.#deps.workspace(), request)
  }

  /** Run full controlled verification (compliance audit + real CLI example checks) and return structured evidence. */
  async verify(options: {
    readonly relativeDir?: string | undefined
    readonly kind?: ComponentKind | undefined
  } = {}): Promise<VerificationEvidence> {
    const compliance = await this.check({
      relativeDir: options.relativeDir,
      kind: options.kind,
      runCliChecks: true,
    })
    const commands: EvidenceCommandRecord[] = []
    for (const ex of [...compliance.examples.positive, ...compliance.examples.negative]) {
      commands.push({
        label: `${ex.expected === 'pass' ? 'positive' : 'negative'}:${ex.relativePath}`,
        command: ['marqdo', 'check', ex.relativePath, '--emit', '<analysis.json>'],
        cwd: compliance.relative_root,
        exit_code: ex.exitCode,
        status: ex.status,
        summary: ex.detail,
      })
    }
    const unverified = [...compliance.unverified]
    const status: ComplianceStatus = compliance.status
    const base: Omit<VerificationEvidence, 'markdown'> = {
      schema: 'marqdo.mqdh.dev-evidence',
      schema_version: 1,
      component_kind: compliance.component_kind,
      relative_root: compliance.relative_root,
      status,
      generated_at: new Date().toISOString(),
      workspace_sha: compliance.workspace_sha,
      cli: compliance.cli,
      commands,
      compliance,
      unverified,
    }
    return { ...base, markdown: renderEvidenceMarkdown(base) }
  }
}
