/**
 * Workspace component discovery and fail-closed ecosystem compliance auditor.
 *
 * Enforces Marqdo repository conventions (minimum file set, AGENTS convention
 * marker, anti-bloat gitlink depth limit, secret/private-path leak guards,
 * kind-specific tool/std/ext/app contract boundaries) and delegates `.mq.md`
 * protocol checking to the active `marqdo` CLI (`check --emit`, Analysis 3).
 *
 * @module @marqdo/mqdh-harness/dev/inspect
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { digestFile, isFile } from '../core/fsx.ts'
import { runProcess } from '../core/process.ts'
import type { MarqdoCli } from '../execution/cli.ts'
import type {
  ComplianceFinding,
  ComplianceReport,
  ComplianceStatus,
  ComponentInspection,
  ComponentKind,
  ExampleCheckResult,
} from './types.ts'

/** Required marker in every active component's AGENTS.md. */
export const REPO_CONVENTIONS_MARKER = '<!-- marqdo:repo-conventions v1 -->'

/** Supported Marqdo Tool API and protocol revisions. */
export const SUPPORTED_TOOL_API_REVISION = 1
export const SUPPORTED_ANALYSIS_VERSION = 3
export const SUPPORTED_OBSERVATION_VERSION = 1

const SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', '.ci', '.dsh-build', 'coverage'])
const MAX_SCAN_FILES = 300
const MAX_SCAN_FILE_BYTES = 256 * 1024

const SECRET_PATTERNS: readonly { readonly code: string; readonly label: string; readonly pattern: RegExp }[] = [
  { code: 'dev.leak.private_key', label: 'PEM private key block', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { code: 'dev.leak.openai_key', label: 'API secret key token (sk-...)', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { code: 'dev.leak.github_token', label: 'GitHub personal/OAuth token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { code: 'dev.leak.aws_key', label: 'AWS access key id', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    code: 'dev.leak.hardcoded_secret',
    label: 'hardcoded secret/token literal',
    pattern: /\b(?:api_key|apiKey|secret_key|secretKey|access_token|private_token)\s*[:=]\s*['"][A-Za-z0-9._-]{16,}['"]/,
  },
]

const PRIVATE_PATH_PATTERNS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: 'Unix /root/ absolute path', pattern: /(?:^|[\s"'`(])\/root\/[A-Za-z0-9._/-]+/ },
  { label: 'Unix /home/<user>/ absolute path', pattern: /(?:^|[\s"'`(])\/home\/[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+/ },
  { label: 'macOS /Users/<user>/ absolute path', pattern: /(?:^|[\s"'`(])\/Users\/[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+/ },
  { label: 'Windows C:\\Users\\ absolute path', pattern: /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/ },
]

const EXT_FORBIDDEN_IMPORTS: readonly { readonly code: string; readonly label: string; readonly pattern: RegExp }[] = [
  {
    code: 'dev.ext.private_cli_crate',
    label: 'CLI private Rust crate dependency',
    pattern: /\b(?:marqdo-parser|marqdo-eval|marqdo-runtime|marqdo-core)\b|\.\.\/(?:cli\/crates|\.\.\/cli\/crates)/,
  },
  {
    code: 'dev.ext.raw_html_or_js',
    label: 'raw HTML or business JS injection in extension',
    pattern: /\bdangerouslySetInnerHTML\b|\binnerHTML\b|\bouterHTML\b|\bdocument\.write\s*\(|<script\b/i,
  },
]

/** Resolve a workspace-relative component directory without escaping the workspace root. */
export function resolveComponentRoot(workspace: string, relativeDir?: string): { root: string; relativeRoot: string } {
  const wsRoot = resolve(workspace)
  if (!relativeDir || relativeDir.trim() === '' || relativeDir.trim() === '.') {
    return { root: wsRoot, relativeRoot: '.' }
  }
  const trimmed = relativeDir.trim()
  if (isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed)) {
    throw new Error(`component path must be workspace-relative: ${trimmed}`)
  }
  const absolute = resolve(wsRoot, trimmed)
  const rel = relative(wsRoot, absolute)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`component path escapes the workspace: ${trimmed}`)
  }
  return { root: absolute, relativeRoot: rel === '' ? '.' : rel.replaceAll('\\', '/') }
}

/** Collect bounded relative file paths under `root`. */
async function listFiles(root: string): Promise<string[]> {
  const results: string[] = []
  const walk = async (dir: string, prefix: string): Promise<void> => {
    if (results.length >= MAX_SCAN_FILES) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (results.length >= MAX_SCAN_FILES) return
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await walk(join(dir, entry.name), prefix ? `${prefix}/${entry.name}` : entry.name)
      } else if (entry.isFile()) {
        results.push(prefix ? `${prefix}/${entry.name}` : entry.name)
      }
    }
  }
  await walk(root, '')
  return results
}

/** Read the git HEAD SHA for a directory when inside a git worktree. */
async function readGitSha(root: string): Promise<string | null> {
  try {
    const run = await runProcess('git', ['-C', root, 'rev-parse', 'HEAD'], {
      cwd: root,
      limits: { timeoutMs: 5_000, maxOutputBytes: 4096 },
    })
    if (run.exitCode !== 0) return null
    const sha = run.stdout.trim()
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null
  } catch {
    return null
  }
}

/** Classify whether an example path represents a negative (expected-fail) case. */
function isNegativeExample(relPath: string): boolean {
  return /(?:^|\/|[-_.])(?:neg|negative|invalid|bad|fail|reject)(?:[-_./]|$)/i.test(relPath)
}

/** Auto-detect the ecosystem component kind from manifests and files. */
async function detectKind(
  root: string,
  files: readonly string[],
  explicitKind?: ComponentKind,
): Promise<{ kind: ComponentKind | 'unknown'; reason: string }> {
  if (explicitKind) {
    return { kind: explicitKind, reason: `explicitly specified as ${explicitKind}` }
  }
  if (files.includes('tool.json')) {
    return { kind: 'tool', reason: 'detected tool.json manifest' }
  }
  if (files.includes('extension.json')) {
    return { kind: 'ext', reason: 'detected extension.json contract manifest' }
  }
  if (files.includes('app.json')) {
    return { kind: 'app', reason: 'detected app.json manifest' }
  }
  const hasPkg = files.includes('package.json')
  if (hasPkg) {
    try {
      const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<string, unknown>
      const name = typeof pkg.name === 'string' ? pkg.name : ''
      if (name.includes('tool') || pkg.marqdoTool !== undefined) {
        return { kind: 'tool', reason: `detected tool from package.json (${name})` }
      }
      if (name.includes('ext-') || name.includes('design') || name.includes('preview')) {
        return { kind: 'ext', reason: `detected ext from package.json (${name})` }
      }
      if (name.includes('app') || name.includes('harness')) {
        return { kind: 'app', reason: `detected app from package.json (${name})` }
      }
    } catch {
      // Malformed package.json will be surfaced in audit findings.
    }
  }
  if (files.includes('Cargo.toml')) {
    try {
      const cargo = await readFile(join(root, 'Cargo.toml'), 'utf8')
      if (/name\s*=\s*"marqdo-tool-/.test(cargo)) {
        return { kind: 'tool', reason: 'detected marqdo-tool-* crate in Cargo.toml' }
      }
      if (/name\s*=\s*"marqdo-ext-/.test(cargo)) {
        return { kind: 'ext', reason: 'detected marqdo-ext-* crate in Cargo.toml' }
      }
    } catch {
      // Ignore read errors here.
    }
  }
  const hasStdModule = files.some(f => f === 'module.mq.md' || /^src\/[^/]+\.mq\.md$/.test(f))
  if (hasStdModule) {
    return { kind: 'std', reason: 'detected Marqdo stdlib module (.mq.md)' }
  }
  if (files.some(f => f === 'config.offline.json')) {
    return { kind: 'app', reason: 'detected app offline config template' }
  }
  return { kind: 'unknown', reason: 'no tool.json, extension.json, app.json, or std module.mq.md manifest found' }
}

/** Inspect a workspace directory and discover component metadata without executing anything. */
export async function inspectComponent(
  workspace: string,
  relativeDir?: string,
  explicitKind?: ComponentKind,
): Promise<ComponentInspection> {
  const { root, relativeRoot } = resolveComponentRoot(workspace, relativeDir)
  const files = await listFiles(root)
  const detected = await detectKind(root, files, explicitKind)
  const manifests = files.filter(f =>
    f === 'tool.json' || f === 'extension.json' || f === 'app.json'
    || f === 'package.json' || f === 'Cargo.toml' || f === 'components.toml' || f === 'config.offline.json',
  )
  const hasReadme = files.includes('README.md')
  const hasAgents = files.includes('AGENTS.md')
  let hasConventionMarker = false
  if (hasAgents) {
    try {
      const agentsText = await readFile(join(root, 'AGENTS.md'), 'utf8')
      hasConventionMarker = agentsText.includes(REPO_CONVENTIONS_MARKER)
    } catch {
      hasConventionMarker = false
    }
  }
  const entrypoints = files.filter(f =>
    f === 'scripts/ci.sh' || f === 'scripts/integration.sh' || f === 'scripts/verify.sh'
    || f === 'src/main.mjs' || f === 'src/index.mjs' || f === 'module.mq.md',
  )
  const mqFiles = files.filter(f => f.endsWith('.mq.md'))
  const negativeExamples = mqFiles.filter(isNegativeExample)
  const positiveExamples = mqFiles.filter(f => !isNegativeExample(f) && (f.startsWith('examples/') || f.startsWith('tests/') || f === 'module.mq.md'))
  const workspaceSha = await readGitSha(root)
  return {
    root,
    relativeRoot,
    detectedKind: detected.kind,
    detectionReason: detected.reason,
    manifests,
    hasReadme,
    hasAgents,
    hasConventionMarker,
    entrypoints,
    positiveExamples,
    negativeExamples,
    workspaceSha,
  }
}

/** Check whether a text file contains leaked secrets or private absolute paths. */
async function scanTextFilesForLeaksAndContracts(
  root: string,
  files: readonly string[],
  kind: ComponentKind | 'unknown',
  findings: ComplianceFinding[],
): Promise<void> {
  for (const rel of files) {
    if (/\.(?:png|jpe?g|gif|webp|ico|icns|bmp|wasm|node|tar|gz|xz|zip|sqlite|db|pdf)$/i.test(rel)) continue
    const full = join(root, rel)
    let st
    try {
      st = await stat(full)
    } catch {
      continue
    }
    if (!st.isFile() || st.size > MAX_SCAN_FILE_BYTES) continue
    let text: string
    try {
      text = await readFile(full, 'utf8')
    } catch {
      continue
    }
    if (text.includes('\0')) continue
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? ''
      for (const secret of SECRET_PATTERNS) {
        if (secret.pattern.test(line)) {
          findings.push({
            code: secret.code,
            severity: 'error',
            rule: 'anti-leak.secrets',
            message: `Potential ${secret.label} detected in ${rel}:${String(i + 1)}`,
            path: rel,
            line: i + 1,
            remediation: 'Remove hardcoded secrets/tokens; pass credentials only by environment variable name at runtime.',
          })
        }
      }
      for (const priv of PRIVATE_PATH_PATTERNS) {
        if (priv.pattern.test(line)) {
          findings.push({
            code: 'dev.leak.private_path',
            severity: 'error',
            rule: 'anti-leak.private-path',
            message: `Private absolute path (${priv.label}) detected in ${rel}:${String(i + 1)}`,
            path: rel,
            line: i + 1,
            remediation: 'Replace host-specific absolute paths with workspace-relative paths or documented environment variables.',
          })
        }
      }
      if (kind === 'ext' && !rel.endsWith('.mq.md')) {
        for (const forbidden of EXT_FORBIDDEN_IMPORTS) {
          if (forbidden.pattern.test(line)) {
            findings.push({
              code: forbidden.code,
              severity: 'error',
              rule: 'ext.author-contract',
              message: `Extension contract violation (${forbidden.label}) in ${rel}:${String(i + 1)}`,
              path: rel,
              line: i + 1,
              remediation: 'Extensions must consume public CLI Analysis 3 only and never depend on private CLI crates or inject raw HTML/business JS.',
            })
          }
        }
      }
    }
  }
}

/** Validate `tool.json` protocol declarations fail-closed. */
async function auditToolManifest(root: string, findings: ComplianceFinding[]): Promise<void> {
  const path = join(root, 'tool.json')
  if (!(await isFile(path))) {
    findings.push({
      code: 'dev.tool.missing_manifest',
      severity: 'error',
      rule: 'tool.manifest',
      message: 'Tool component is missing tool.json',
      path: 'tool.json',
      remediation: 'Add tool.json declaring name, version, entry, and requires.{api_revision, analysis, observation}.',
    })
    return
  }
  let parsed: Record<string, unknown>
  try {
    const raw: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('must be a JSON object')
    parsed = raw as Record<string, unknown>
  } catch (error) {
    findings.push({
      code: 'dev.tool.invalid_manifest',
      severity: 'error',
      rule: 'tool.manifest',
      message: `Invalid tool.json: ${error instanceof Error ? error.message : String(error)}`,
      path: 'tool.json',
      remediation: 'Fix JSON syntax and declare a valid tool manifest object.',
    })
    return
  }
  if (typeof parsed.name !== 'string' || !/^[a-z][a-z0-9-]{1,48}$/.test(parsed.name)) {
    findings.push({
      code: 'dev.tool.invalid_name',
      severity: 'error',
      rule: 'tool.manifest',
      message: `Invalid tool.json name: ${String(parsed.name)}`,
      path: 'tool.json',
      remediation: 'Set tool.json "name" to a lowercase kebab-case identifier (e.g. "my-checker").',
    })
  }
  const requires = (typeof parsed.requires === 'object' && parsed.requires !== null && !Array.isArray(parsed.requires))
    ? parsed.requires as Record<string, unknown>
    : null
  if (!requires) {
    findings.push({
      code: 'dev.tool.missing_requires',
      severity: 'error',
      rule: 'tool.protocol',
      message: 'tool.json is missing "requires" protocol declaration',
      path: 'tool.json',
      remediation: `Declare "requires": { "api_revision": ${String(SUPPORTED_TOOL_API_REVISION)}, "analysis": ${String(SUPPORTED_ANALYSIS_VERSION)}, "observation": ${String(SUPPORTED_OBSERVATION_VERSION)} }.`,
    })
    return
  }
  const apiRev = requires.api_revision ?? requires.tool_api_revision
  if (apiRev !== SUPPORTED_TOOL_API_REVISION) {
    findings.push({
      code: 'dev.tool.unsupported_api_revision',
      severity: 'error',
      rule: 'tool.protocol',
      message: `Unsupported tool api_revision: ${String(apiRev)} (expected ${String(SUPPORTED_TOOL_API_REVISION)})`,
      path: 'tool.json',
      remediation: `Set requires.api_revision to ${String(SUPPORTED_TOOL_API_REVISION)}.`,
    })
  }
  if (requires.analysis !== undefined && requires.analysis !== SUPPORTED_ANALYSIS_VERSION) {
    findings.push({
      code: 'dev.tool.unsupported_analysis_version',
      severity: 'error',
      rule: 'tool.protocol',
      message: `Unsupported Analysis protocol version: ${String(requires.analysis)} (expected ${String(SUPPORTED_ANALYSIS_VERSION)})`,
      path: 'tool.json',
      remediation: `Align requires.analysis with the public CLI Analysis revision ${String(SUPPORTED_ANALYSIS_VERSION)}.`,
    })
  }
  if (requires.observation !== undefined && requires.observation !== SUPPORTED_OBSERVATION_VERSION) {
    findings.push({
      code: 'dev.tool.unsupported_observation_version',
      severity: 'error',
      rule: 'tool.protocol',
      message: `Unsupported Observation protocol version: ${String(requires.observation)} (expected ${String(SUPPORTED_OBSERVATION_VERSION)})`,
      path: 'tool.json',
      remediation: `Align requires.observation with the public CLI Observation revision ${String(SUPPORTED_OBSERVATION_VERSION)}.`,
    })
  }
  if (requires.analysis === undefined && requires.observation === undefined) {
    findings.push({
      code: 'dev.tool.missing_protocol_target',
      severity: 'error',
      rule: 'tool.protocol',
      message: 'tool.json requires must declare at least one protocol contract (analysis or observation)',
      path: 'tool.json',
      remediation: `Add "analysis": ${String(SUPPORTED_ANALYSIS_VERSION)} and/or "observation": ${String(SUPPORTED_OBSERVATION_VERSION)} under "requires".`,
    })
  }
}

/** Validate `ext` contract manifest and boundaries. */
async function auditExtManifest(root: string, findings: ComplianceFinding[]): Promise<void> {
  const path = join(root, 'extension.json')
  if (!(await isFile(path))) {
    findings.push({
      code: 'dev.ext.missing_manifest',
      severity: 'warning',
      rule: 'ext.author-contract',
      message: 'Extension has no extension.json declaring offline/deterministic contract metadata',
      path: 'extension.json',
      remediation: 'Add extension.json declaring domain, offline: true, deterministic: true, and consumes.analysis: 3.',
    })
    return
  }
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    if (parsed.offline !== true || parsed.deterministic !== true) {
      findings.push({
        code: 'dev.ext.nondeterministic_or_online',
        severity: 'error',
        rule: 'ext.author-contract',
        message: 'Extension contract must explicitly declare offline: true and deterministic: true',
        path: 'extension.json',
        remediation: 'Keep prototype/domain extension interpretation finite, deterministic, and offline.',
      })
    }
    const consumes = parsed.consumes as Record<string, unknown> | undefined
    if (consumes?.analysis !== SUPPORTED_ANALYSIS_VERSION) {
      findings.push({
        code: 'dev.ext.unsupported_analysis_version',
        severity: 'error',
        rule: 'ext.author-contract',
        message: `Extension consumes unsupported Analysis version: ${String(consumes?.analysis)} (expected ${String(SUPPORTED_ANALYSIS_VERSION)})`,
        path: 'extension.json',
        remediation: `Consume public CLI check --emit Analysis revision ${String(SUPPORTED_ANALYSIS_VERSION)} only.`,
      })
    }
  } catch (error) {
    findings.push({
      code: 'dev.ext.invalid_manifest',
      severity: 'error',
      rule: 'ext.author-contract',
      message: `Invalid extension.json: ${error instanceof Error ? error.message : String(error)}`,
      path: 'extension.json',
      remediation: 'Fix JSON syntax in extension.json.',
    })
  }
}

/** Validate `app` compatibility and offline config declarations. */
async function auditAppManifest(root: string, findings: ComplianceFinding[]): Promise<void> {
  const path = join(root, 'app.json')
  if (!(await isFile(path))) {
    findings.push({
      code: 'dev.app.missing_manifest',
      severity: 'warning',
      rule: 'app.compatibility',
      message: 'App component has no app.json runtime compatibility manifest',
      path: 'app.json',
      remediation: 'Add app.json declaring compatible CLI/runtime contract versions and entry script.',
    })
    return
  }
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    const runtime = parsed.runtime as Record<string, unknown> | undefined
    if (typeof runtime?.cli !== 'string' || runtime.cli.trim() === '') {
      findings.push({
        code: 'dev.app.missing_cli_compat',
        severity: 'error',
        rule: 'app.compatibility',
        message: 'app.json must declare a pinned runtime.cli compatibility range or version',
        path: 'app.json',
        remediation: 'Set runtime.cli in app.json (for example ">=3.1.0-beta.1").',
      })
    }
  } catch (error) {
    findings.push({
      code: 'dev.app.invalid_manifest',
      severity: 'error',
      rule: 'app.compatibility',
      message: `Invalid app.json: ${error instanceof Error ? error.message : String(error)}`,
      path: 'app.json',
      remediation: 'Fix JSON syntax in app.json.',
    })
  }
}

/** Run static compliance audit + optional real `marqdo check --emit` on positive/negative `.mq.md` examples. */
export async function checkComponentCompliance(options: {
  readonly workspace: string
  readonly relativeDir?: string | undefined
  readonly kind?: ComponentKind | undefined
  readonly cli?: (() => Promise<MarqdoCli | undefined>) | undefined
  readonly runCliChecks?: boolean | undefined
}): Promise<ComplianceReport> {
  const inspection = await inspectComponent(options.workspace, options.relativeDir, options.kind)
  const files = await listFiles(inspection.root)
  const findings: ComplianceFinding[] = []
  const unverified: string[] = []

  // 1. Minimum file set & convention marker (anti-bloat mandatory rules).
  if (!inspection.hasReadme) {
    findings.push({
      code: 'dev.minset.missing_readme',
      severity: 'error',
      rule: 'conventions.minimum-files',
      message: 'Missing README.md',
      path: 'README.md',
      remediation: 'Add README.md documenting responsibility, call boundary, and real verification entry.',
    })
  }
  if (!inspection.hasAgents) {
    findings.push({
      code: 'dev.minset.missing_agents',
      severity: 'error',
      rule: 'conventions.minimum-files',
      message: 'Missing AGENTS.md',
      path: 'AGENTS.md',
      remediation: `Add AGENTS.md including ${REPO_CONVENTIONS_MARKER} and a link to docs/REPOSITORY-CONVENTIONS.md.`,
    })
  } else if (!inspection.hasConventionMarker) {
    findings.push({
      code: 'dev.minset.missing_convention_marker',
      severity: 'error',
      rule: 'conventions.agents-marker',
      message: `AGENTS.md is missing required marker ${REPO_CONVENTIONS_MARKER}`,
      path: 'AGENTS.md',
      remediation: `Include ${REPO_CONVENTIONS_MARKER} and reference docs/REPOSITORY-CONVENTIONS.md in AGENTS.md.`,
    })
  }
  if (inspection.entrypoints.length === 0) {
    findings.push({
      code: 'dev.minset.missing_entry',
      severity: 'error',
      rule: 'conventions.real-entry',
      message: 'No runnable verification or component entry found (expected scripts/ci.sh, scripts/integration.sh, or src entrypoint)',
      remediation: 'Provide a real executable CI/verification entry such as scripts/ci.sh.',
    })
  }
  if (inspection.positiveExamples.length === 0) {
    findings.push({
      code: 'dev.minset.missing_positive_example',
      severity: 'error',
      rule: 'conventions.examples',
      message: 'Missing positive .mq.md example (under examples/, tests/, or module.mq.md)',
      remediation: 'Add at least one minimal valid positive example under examples/positive.mq.md.',
    })
  }
  if (inspection.negativeExamples.length === 0) {
    findings.push({
      code: 'dev.minset.missing_negative_example',
      severity: 'error',
      rule: 'conventions.examples',
      message: 'Missing negative .mq.md example (expected fail-closed case such as examples/negative.mq.md)',
      remediation: 'Add at least one minimal invalid negative example under examples/negative.mq.md.',
    })
  }

  // 2. Anti-bloat gitlink depth guard (max 2 levels in governance tree; nested .gitmodules inside component violates rule).
  const nestedGitmodules = files.filter(f => f === '.gitmodules' || f.endsWith('/.gitmodules'))
  if (nestedGitmodules.length > 0) {
    findings.push({
      code: 'dev.antibloat.nested_gitmodules',
      severity: 'error',
      rule: 'conventions.gitlink-depth',
      message: `Nested .gitmodules found inside component (${nestedGitmodules.join(', ')}); governance tree forbids third-level gitlinks`,
      path: nestedGitmodules[0],
      remediation: 'Remove nested submodules inside leaf components; keep governance tree at most two gitlink levels.',
    })
  }

  // 3. Kind-specific contract validation.
  if (inspection.detectedKind === 'unknown') {
    findings.push({
      code: 'dev.kind.unknown',
      severity: 'error',
      rule: 'conventions.component-kind',
      message: `Cannot identify component kind: ${inspection.detectionReason}`,
      remediation: 'Add tool.json, extension.json, app.json, or module.mq.md, or specify --kind tool|std|ext|app.',
    })
  } else if (inspection.detectedKind === 'tool') {
    await auditToolManifest(inspection.root, findings)
  } else if (inspection.detectedKind === 'ext') {
    await auditExtManifest(inspection.root, findings)
  } else if (inspection.detectedKind === 'app') {
    await auditAppManifest(inspection.root, findings)
  } else if (inspection.detectedKind === 'std') {
    if (!files.some(f => f.endsWith('.mq.md') && !isNegativeExample(f))) {
      findings.push({
        code: 'dev.std.missing_module',
        severity: 'error',
        rule: 'std.module',
        message: 'Std component is missing a valid .mq.md module source',
        remediation: 'Add a deterministic .mq.md module file (for example module.mq.md).',
      })
    }
  }

  // 4. Secret, private-path, and extension contract scan across text files.
  await scanTextFilesForLeaksAndContracts(inspection.root, files, inspection.detectedKind, findings)

  // 5. Real CLI protocol check on positive & negative `.mq.md` examples.
  let cliAvailable = false
  let cliVersion: string | null = null
  let cliBinDigest: string | null = null
  const positiveResults: ExampleCheckResult[] = []
  const negativeResults: ExampleCheckResult[] = []

  if (options.runCliChecks !== false && options.cli !== undefined) {
    let activeCli: MarqdoCli | undefined
    try {
      activeCli = await options.cli()
      if (activeCli) {
        cliAvailable = true
        cliVersion = activeCli.version ?? null
        cliBinDigest = await digestFile(activeCli.bin).catch(() => null)
      } else {
        unverified.push('marqdo CLI not installed in active environment; .mq.md protocol examples not executed')
      }
    } catch (error) {
      unverified.push(`marqdo CLI unavailable (${error instanceof Error ? error.message : String(error)}); .mq.md protocol examples not executed`)
    }

    if (activeCli) {
      const prefix = inspection.relativeRoot === '.' ? '' : `${inspection.relativeRoot}/`
      for (const rel of inspection.positiveExamples) {
        const wsRel = `${prefix}${rel}`
        try {
          const checked = await activeCli.check(wsRel)
          const errCount = checked.analysis.diagnostics.filter(d => d.severity === 'error').length
          const ok = errCount === 0
          positiveResults.push({
            relativePath: rel,
            expected: 'pass',
            status: ok ? 'PASS' : 'FAIL',
            exitCode: checked.run.exitCode,
            analysisDigest: checked.analysis.digest,
            errorCount: errCount,
            detail: ok ? `Analysis 3 OK (${String(checked.analysis.functions.length)} function(s))` : `unexpected ${String(errCount)} error diagnostic(s)`,
          })
          if (!ok) {
            findings.push({
              code: 'dev.example.positive_failed',
              severity: 'error',
              rule: 'cli.analysis3',
              message: `Positive example ${rel} failed marqdo check with ${String(errCount)} error(s)`,
              path: rel,
              remediation: 'Fix Marqdo syntax/semantics in the positive example until marqdo check --emit passes cleanly.',
            })
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          positiveResults.push({
            relativePath: rel,
            expected: 'pass',
            status: 'FAIL',
            exitCode: 1,
            analysisDigest: null,
            errorCount: 1,
            detail: msg,
          })
          findings.push({
            code: 'dev.example.positive_failed',
            severity: 'error',
            rule: 'cli.analysis3',
            message: `Positive example ${rel} failed marqdo check: ${msg}`,
            path: rel,
            remediation: 'Ensure the positive example is valid Marqdo accepted by the active CLI.',
          })
        }
      }

      for (const rel of inspection.negativeExamples) {
        const wsRel = `${prefix}${rel}`
        try {
          const checked = await activeCli.check(wsRel)
          const errCount = checked.analysis.diagnostics.filter(d => d.severity === 'error').length
          if (errCount > 0) {
            negativeResults.push({
              relativePath: rel,
              expected: 'fail',
              status: 'PASS',
              exitCode: checked.run.exitCode,
              analysisDigest: checked.analysis.digest,
              errorCount: errCount,
              detail: `fail-closed rejected with ${String(errCount)} diagnostic error(s)`,
            })
          } else {
            negativeResults.push({
              relativePath: rel,
              expected: 'fail',
              status: 'FAIL',
              exitCode: checked.run.exitCode,
              analysisDigest: checked.analysis.digest,
              errorCount: 0,
              detail: 'negative example unexpectedly passed marqdo check with 0 errors',
            })
            findings.push({
              code: 'dev.example.negative_passed',
              severity: 'error',
              rule: 'cli.analysis3',
              message: `Negative example ${rel} unexpectedly passed marqdo check`,
              path: rel,
              remediation: 'Make the negative example a genuine failing case rejected by marqdo check.',
            })
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          negativeResults.push({
            relativePath: rel,
            expected: 'fail',
            status: 'PASS',
            exitCode: 1,
            analysisDigest: null,
            errorCount: 1,
            detail: `fail-closed rejected: ${msg.slice(0, 200)}`,
          })
        }
      }
    }
  } else {
    unverified.push('CLI protocol checks skipped by request')
  }

  const errors = findings.filter(f => f.severity === 'error').length
  const warnings = findings.filter(f => f.severity === 'warning').length
  const info = findings.filter(f => f.severity === 'info').length
  const status: ComplianceStatus = errors > 0
    ? 'FAIL'
    : (unverified.length > 0 ? 'UNVERIFIED' : 'PASS')

  return {
    schema: 'marqdo.mqdh.dev-compliance',
    schema_version: 1,
    component_kind: inspection.detectedKind,
    root: inspection.root,
    relative_root: inspection.relativeRoot,
    status,
    checked_at: new Date().toISOString(),
    workspace_sha: inspection.workspaceSha,
    cli: {
      available: cliAvailable,
      version: cliVersion,
      bin_digest: cliBinDigest,
    },
    inspection,
    findings,
    examples: {
      positive: positiveResults,
      negative: negativeResults,
    },
    unverified,
    summary: { errors, warnings, info },
  }
}
