/**
 * Marqdo native project knowledge compilation, navigation and knowledge-as-tool workbench.
 *
 * The Harness owns explicit local project scope selection, lifecycle orchestration
 * (`compile`/`check`/`query`/rebuild via the installed `marqdo-knowledge` CLI),
 * cross-document link & backlink outer navigation, non-destructive organization
 * hints, Analysis 3 callable verification, and reviewed outcome provenance auditing.
 *
 * Source Markdown/Marqdo files remain the single authoritative source of truth;
 * `.marqdo/knowledge.sqlite` is a rebuildable derived projection owned by
 * `marqdo-knowledge`. Static compilation, checking, querying and link navigation
 * never execute `.mq.md` documents and never make external network requests.
 *
 * @module @marqdo/mqdh-harness/knowledge/project
 */

import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { assertWithin, digestFile, isDirectory, isWithin, listRegularFiles, readJson } from '../core/fsx.ts'
import { runProcess } from '../core/process.ts'
import { formatSignature } from '../execution/analysis.ts'
import {
  functionDefaultsMap,
  functionParamsJsonSchema,
  qualifiedFunctionName,
} from '../execution/call-adapter.ts'
import type { CheckedDocument, MarqdoCli } from '../execution/cli.ts'
import type { EvidenceStore } from '../execution/evidence.ts'
import { extractSectionSummary } from '../execution/function-tools.ts'
import type { KnowledgeCollection, KnowledgeManager, KnowledgeSource } from './manager.ts'

/** Environment variable for an explicit standalone `marqdo-knowledge` binary override. */
export const MQDH_KNOWLEDGE_BIN_ENV = 'MQDH_KNOWLEDGE_BIN'

const MAX_SCAN_FILES = 1000
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024
const MAX_SNIPPET_CHARS = 1200

/** Diagnostic classification aligned with Knowledge contract codes. */
export type DiagnosticCategory = 'broken' | 'ambiguous' | 'out_of_scope' | 'stale' | 'other'

/** Classified link state for cross-document navigation. */
export type LinkState = 'resolved' | 'broken' | 'ambiguous' | 'external' | 'out_of_scope' | 'unverified'

/** One diagnostic emitted by `marqdo-knowledge`. */
export interface ProjectKnowledgeDiagnostic {
  readonly code: string
  readonly severity: string
  readonly message: string
  readonly path: string | null
  readonly span: { readonly start: number; readonly end: number } | null
  readonly hints: readonly string[]
  readonly category: DiagnosticCategory
}

/** Tool availability projection for project knowledge compilation. */
export interface ProjectKnowledgeToolInfo {
  readonly available: boolean
  readonly mode: 'standalone' | 'cli-tool' | 'unavailable'
  readonly binary_path: string | null
  readonly cli_bin: string | null
  readonly tool_home: string | null
  readonly note: string
}

/** One heading discovered statically for anchor lookup & duplicate detection. */
export interface DocumentHeading {
  readonly text: string
  readonly anchor: string
  readonly level: number
  readonly line: number
  readonly duplicated: boolean
}

/** One outgoing Markdown link classified for the reader outer layer. */
export interface OutgoingDocumentLink {
  readonly label: string
  readonly raw_target: string
  readonly target_path: string | null
  readonly workspace_target_path: string | null
  readonly anchor: string | null
  readonly state: LinkState
  readonly can_open: boolean
  readonly offline_read_only: boolean
  readonly reason: string
  readonly line: number
  readonly span: { readonly start: number; readonly end: number }
}

/** One reverse reference (backlink) pointing into the opened document. */
export interface IncomingDocumentLink {
  readonly source_path: string
  readonly workspace_source_path: string
  readonly source_digest: string
  readonly source_section: string | null
  readonly source_anchor: string | null
  readonly target_anchor: string | null
  readonly label: string
  readonly line: number
  readonly snippet: string
  readonly via: 'knowledge-index' | 'source-scan'
}

/** Non-destructive project organization hint (never auto-written to source). */
export interface OrganizationHint {
  readonly kind: 'unreachable_from_entry' | 'unlinked_document'
  readonly path: string
  readonly workspace_path: string
  readonly advisory: true
  readonly auto_write: false
  readonly message: string
}

/** Result of `compile` or `rebuild` against a project scope. */
export interface ProjectKnowledgeCompileResult {
  readonly ok: boolean
  readonly scope: string
  readonly rebuild: boolean
  readonly current: boolean
  readonly snapshot_digest: string | null
  readonly tool_version: string | null
  readonly counts: {
    readonly documents: number
    readonly nodes: number
    readonly edges: number
    readonly search_units: number
    readonly errors: number
    readonly warnings: number
  }
  readonly diagnostics: readonly ProjectKnowledgeDiagnostic[]
  readonly error: {
    readonly code: string
    readonly message: string
    readonly hints: readonly string[]
  } | null
}

/** Result of `check` against a project scope. */
export interface ProjectKnowledgeCheckResult {
  readonly ok: boolean
  readonly scope: string
  readonly database: 'current' | 'stale' | 'absent' | 'error'
  readonly current: boolean
  readonly snapshot_digest: string | null
  readonly database_snapshot_digest: string | null
  readonly tool_version: string | null
  readonly entry_document: string | null
  readonly counts: {
    readonly documents: number
    readonly errors: number
    readonly warnings: number
    readonly broken_links: number
    readonly ambiguous_links: number
    readonly external_links: number
    readonly out_of_scope_links: number
    readonly unverified_links: number
  }
  readonly diagnostics: readonly ProjectKnowledgeDiagnostic[]
  readonly organization_hints: readonly OrganizationHint[]
  readonly error: {
    readonly code: string
    readonly message: string
    readonly hints: readonly string[]
  } | null
}

/** Verified callable function projection attached to a Knowledge hit or document. */
export interface VerifiedCallableCandidate {
  readonly target: string
  readonly workspace_candidate_id: string
  readonly relative_path: string
  readonly qualified_name: string
  readonly signature: string
  readonly param_schema: Record<string, unknown>
  readonly defaults: Record<string, unknown>
  readonly effects: readonly string[]
  readonly source_digest: string
  readonly analysis_digest: string
  readonly doc_summary: string
  readonly recommended_mode: 'pure' | 'project'
}

/** One bounded hit returned by project knowledge query. */
export interface ProjectKnowledgeHit {
  readonly id: string
  readonly workspace_candidate_id: string
  readonly kind: string
  readonly title: string
  readonly disambiguated_label: string
  readonly snippet: string
  readonly score: number | null
  readonly source: {
    readonly path: string
    readonly workspace_path: string
    readonly digest: string
    readonly span: { readonly start: number; readonly end: number } | null
  }
  readonly location: {
    readonly path: readonly string[]
    readonly anchors: readonly string[]
    readonly primary_anchor: string | null
    readonly level: number | null
    readonly mode: string | null
    readonly unit_id: string | null
    readonly unit_kind: string | null
  }
  readonly evidence: {
    readonly snapshot_digest: string | null
    readonly source_digest: string | null
    readonly status: string
  }
  readonly matches: readonly { readonly channel: string; readonly field: string }[]
  readonly callable: VerifiedCallableCandidate | null
  readonly raw_callable: unknown
}

/** Result of `query` against a project scope. */
export interface ProjectKnowledgeQueryResult {
  readonly ok: boolean
  readonly scope: string
  readonly query: string
  readonly current: boolean
  readonly stale: boolean
  readonly missing: boolean
  readonly snapshot_digest: string | null
  readonly tool_version: string | null
  readonly channels: readonly string[]
  readonly truncated: boolean
  readonly hits: readonly ProjectKnowledgeHit[]
  readonly diagnostics: readonly ProjectKnowledgeDiagnostic[]
  readonly error: {
    readonly code: string
    readonly message: string
    readonly hints: readonly string[]
  } | null
}

/** Cross-document navigation & callable discovery payload for the reader outer layer. */
export interface ProjectDocumentLinksResult {
  readonly scope: string
  readonly document: {
    readonly path: string
    readonly workspace_path: string
    readonly digest: string
    readonly headings: readonly DocumentHeading[]
  }
  readonly database: 'current' | 'stale' | 'absent' | 'error'
  readonly outgoing: readonly OutgoingDocumentLink[]
  readonly backlinks: readonly IncomingDocumentLink[]
  readonly callable_candidates: readonly VerifiedCallableCandidate[]
  readonly diagnostics: readonly ProjectKnowledgeDiagnostic[]
  readonly organization_hints: readonly OrganizationHint[]
}

/** Audit result comparing a saved private outcome against current workspace sources. */
export interface OutcomeFreshnessAudit {
  readonly collection_id: string
  readonly rel_path: string
  readonly title: string
  readonly recorded_document: string | null
  readonly recorded_digest: string | null
  readonly recorded_analysis_digest: string | null
  readonly recorded_run_id: string | null
  readonly recorded_rule_source: string | null
  readonly current_digest: string | null
  readonly status: 'current' | 'historical_stale' | 'source_missing' | 'untracked'
  readonly note: string
}

/** Structured project knowledge error. */
export class ProjectKnowledgeError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ProjectKnowledgeError'
    this.code = code
  }
}

/** Minimal dependency surface injected by `MdhRuntime`. */
export interface ProjectKnowledgeOptions {
  readonly workspace: () => string
  readonly cli: () => Promise<MarqdoCli | undefined>
  readonly toolHome: () => Promise<string | undefined>
  readonly checkDocument: (relativePath: string) => Promise<CheckedDocument>
  readonly knowledge: KnowledgeManager
  readonly evidence: EvidenceStore
}

interface ResolvedKnowledgeRunner {
  readonly mode: 'standalone' | 'cli-tool'
  readonly bin: string
  readonly prefixArgs: readonly string[]
  readonly env: Record<string, string>
  readonly cliBin: string
  readonly toolHome: string | null
}

interface RawMarkdownLink {
  readonly label: string
  readonly rawTarget: string
  readonly line: number
  readonly start: number
  readonly end: number
  readonly sectionHeading: string | null
  readonly sectionAnchor: string | null
  readonly snippet: string
}

interface IndexedLocalDoc {
  readonly relPath: string
  readonly workspacePath: string
  readonly digest: string
  readonly text: string
  readonly headings: readonly DocumentHeading[]
  readonly links: readonly RawMarkdownLink[]
}

function classifyDiagnosticCode(code: string): DiagnosticCategory {
  if (code === 'knowledge.reference_missing') return 'broken'
  if (code === 'knowledge.reference_ambiguous') return 'ambiguous'
  if (code === 'knowledge.reference_out_of_scope') return 'out_of_scope'
  if (code === 'knowledge.database_stale' || code === 'knowledge.database_missing') return 'stale'
  return 'other'
}

function parseDiagnostics(raw: unknown): ProjectKnowledgeDiagnostic[] {
  if (!Array.isArray(raw)) return []
  const out: ProjectKnowledgeDiagnostic[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    const code = typeof rec.code === 'string' ? rec.code : 'knowledge.diagnostic'
    const severity = typeof rec.severity === 'string' ? rec.severity : 'warning'
    const message = typeof rec.message === 'string' ? rec.message : ''
    const path = typeof rec.path === 'string' ? rec.path.replaceAll('\\', '/') : null
    const spanRec = typeof rec.span === 'object' && rec.span !== null ? rec.span as Record<string, unknown> : undefined
    const span = spanRec && typeof spanRec.start === 'number' && typeof spanRec.end === 'number'
      ? { start: spanRec.start, end: spanRec.end }
      : null
    const hints = Array.isArray(rec.hints) ? rec.hints.filter((h): h is string => typeof h === 'string') : []
    out.push({ code, severity, message, path, span, hints, category: classifyDiagnosticCode(code) })
  }
  return out
}

function parseErrorEnvelope(stdout: string, stderr: string, exitCode: number): {
  readonly code: string
  readonly message: string
  readonly hints: readonly string[]
} {
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    if (parsed.schema === 'marqdo.knowledge.error' && typeof parsed.error === 'object' && parsed.error !== null) {
      const err = parsed.error as Record<string, unknown>
      return {
        code: typeof err.code === 'string' ? err.code : `knowledge.exit_${String(exitCode)}`,
        message: typeof err.message === 'string' ? err.message : stderr.trim() || `exited ${String(exitCode)}`,
        hints: Array.isArray(err.hints) ? err.hints.filter((h): h is string => typeof h === 'string') : [],
      }
    }
  } catch {
    // Fall through to stderr summary.
  }
  return {
    code: `knowledge.exit_${String(exitCode)}`,
    message: (stderr.trim() || stdout.trim() || `marqdo-knowledge exited ${String(exitCode)}`).slice(0, 600),
    hints: [],
  }
}

/** Normalize a heading text into the anchor form used by Knowledge & View. */
function normalizeHeadingAnchor(rawHeading: string): string {
  const stripped = rawHeading
    .replace(/^@(?:exec|knowledge)\s+/i, '')
    .replace(/\s+#+\s*$/, '')
    .trim()
  return stripped
}

/** Extract Markdown headings outside fenced code blocks (display & anchor lookup only). */
function extractHeadings(text: string): DocumentHeading[] {
  const lines = text.split(/\r?\n/)
  const raw: { text: string; anchor: string; level: number; line: number }[] = []
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (/^\s{0,3}(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (match && match[1] !== undefined && match[2] !== undefined) {
      const headingText = match[2].replace(/\s+#+\s*$/, '').trim()
      const anchor = normalizeHeadingAnchor(headingText)
      raw.push({ text: headingText, anchor, level: match[1].length, line: i + 1 })
    }
  }
  const counts = new Map<string, number>()
  for (const h of raw) counts.set(h.anchor, (counts.get(h.anchor) ?? 0) + 1)
  return raw.map(h => ({
    ...h,
    duplicated: (counts.get(h.anchor) ?? 0) > 1,
  }))
}

/** Extract inline Markdown links outside fenced code blocks for UI classification & reachability. */
function extractMarkdownLinks(text: string): RawMarkdownLink[] {
  const links: RawMarkdownLink[] = []
  const lines = text.split(/\r?\n/)
  let inFence = false
  let byteOffset = 0
  let currentHeading: string | null = null
  let currentAnchor: string | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const lineBytes = Buffer.byteLength(line, 'utf8')
    if (/^\s{0,3}(?:```|~~~)/.test(line)) {
      inFence = !inFence
      byteOffset += lineBytes + 1
      continue
    }
    if (!inFence) {
      const headingMatch = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(line)
      if (headingMatch && headingMatch[1] !== undefined) {
        currentHeading = headingMatch[1].replace(/\s+#+\s*$/, '').trim()
        currentAnchor = normalizeHeadingAnchor(currentHeading)
      }
      const linkRe = /(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
      let match: RegExpExecArray | null
      while ((match = linkRe.exec(line)) !== null) {
        const label = match[1] ?? ''
        const rawTarget = match[2] ?? ''
        const start = byteOffset + Buffer.byteLength(line.slice(0, match.index), 'utf8')
        const end = start + Buffer.byteLength(match[0], 'utf8')
        links.push({
          label,
          rawTarget,
          line: i + 1,
          start,
          end,
          sectionHeading: currentHeading,
          sectionAnchor: currentAnchor,
          snippet: line.trim().slice(0, 240),
        })
      }
    }
    byteOffset += lineBytes + 1
  }
  return links
}

function isExternalUri(rawTarget: string): boolean {
  return /^(?:https?|mailto|ftp):/i.test(rawTarget)
}

function splitTargetAndAnchor(rawTarget: string): { readonly pathPart: string; readonly anchor: string | null } {
  const hash = rawTarget.indexOf('#')
  if (hash === -1) return { pathPart: rawTarget, anchor: null }
  const pathPart = rawTarget.slice(0, hash)
  let anchor = rawTarget.slice(hash + 1)
  try {
    anchor = decodeURIComponent(anchor)
  } catch {
    // Keep raw anchor if percent-encoding is malformed.
  }
  return { pathPart, anchor: anchor.trim() || null }
}

function toPosix(path: string): string {
  return path.replaceAll('\\', '/')
}

/** Project knowledge compilation, checking, querying and reader-link workbench. */
export class ProjectKnowledgeWorkbench {
  readonly #options: ProjectKnowledgeOptions

  constructor(options: ProjectKnowledgeOptions) {
    this.#options = options
  }

  /** Resolve and validate an explicit workspace-relative project scope directory. */
  async resolveScope(scope?: string): Promise<{ readonly scope: string; readonly root: string }> {
    const workspace = this.#options.workspace()
    const trimmed = (scope ?? '.').trim()
    if (trimmed === '' || trimmed === '.') {
      return { scope: '.', root: workspace }
    }
    if (isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed) || trimmed.includes('\0')) {
      throw new ProjectKnowledgeError('knowledge.out_of_scope', `project scope must be workspace-relative: ${trimmed}`)
    }
    const candidate = resolve(workspace, trimmed)
    if (!isWithin(workspace, candidate)) {
      throw new ProjectKnowledgeError('knowledge.out_of_scope', `project scope escapes workspace: ${trimmed}`)
    }
    const info = await lstat(candidate).catch(() => undefined)
    if (info === undefined) {
      throw new ProjectKnowledgeError('knowledge.scope_missing', `project scope directory does not exist: ${trimmed}`)
    }
    if (info.isSymbolicLink()) {
      throw new ProjectKnowledgeError('knowledge.out_of_scope', `project scope must not be a symbolic link: ${trimmed}`)
    }
    if (!info.isDirectory()) {
      throw new ProjectKnowledgeError('knowledge.scope_invalid', `project scope must be a directory: ${trimmed}`)
    }
    const canonicalRoot = await realpath(candidate)
    const canonicalWs = await realpath(workspace)
    if (!isWithin(canonicalWs, canonicalRoot)) {
      throw new ProjectKnowledgeError('knowledge.out_of_scope', `project scope resolves outside workspace: ${trimmed}`)
    }
    const rel = toPosix(relative(workspace, candidate)) || '.'
    return { scope: rel, root: candidate }
  }

  /** Check availability of `marqdo-knowledge` without running it. */
  async toolStatus(): Promise<ProjectKnowledgeToolInfo> {
    const runner = await this.#resolveRunner()
    if (!runner) {
      const cli = await this.#options.cli().catch(() => undefined)
      return {
        available: false,
        mode: 'unavailable',
        binary_path: null,
        cli_bin: cli?.bin ?? null,
        tool_home: await this.#options.toolHome().catch(() => undefined) ?? null,
        note: cli
          ? 'marqdo-knowledge is not installed (install Knowledge Tool or set MQDH_KNOWLEDGE_BIN)'
          : 'no active Marqdo CLI runtime is configured',
      }
    }
    return {
      available: true,
      mode: runner.mode,
      binary_path: runner.bin,
      cli_bin: runner.cliBin,
      tool_home: runner.toolHome,
      note: runner.mode === 'standalone'
        ? 'using standalone marqdo-knowledge binary with explicit MARQDO_BIN'
        : 'using installed marqdo knowledge CLI Tool',
    }
  }

  async #resolveRunner(): Promise<ResolvedKnowledgeRunner | undefined> {
    const cli = await this.#options.cli().catch(() => undefined)
    if (!cli) return undefined

    const overrideBin = process.env[MQDH_KNOWLEDGE_BIN_ENV]?.trim()
    if (overrideBin) {
      if (!isAbsolute(overrideBin)) {
        throw new ProjectKnowledgeError('knowledge.tool_invalid', `${MQDH_KNOWLEDGE_BIN_ENV} must be an absolute path`)
      }
      const info = await stat(overrideBin).catch(() => undefined)
      if (!info || !info.isFile()) {
        throw new ProjectKnowledgeError('knowledge.tool_missing', `${MQDH_KNOWLEDGE_BIN_ENV} does not exist: ${overrideBin}`)
      }
      return {
        mode: 'standalone',
        bin: overrideBin,
        prefixArgs: [],
        env: { MARQDO_BIN: cli.bin },
        cliBin: cli.bin,
        toolHome: null,
      }
    }

    const toolHome = await this.#options.toolHome().catch(() => undefined)
    if (!toolHome) return undefined
    const record = await readJson<Record<string, unknown>>(join(toolHome, 'knowledge', 'record.json')).catch(() => undefined)
    if (!record || record.command !== 'knowledge') return undefined
    const manifest = await readJson<Record<string, unknown>>(join(toolHome, 'knowledge', 'tool.json')).catch(() => undefined)
    if (!manifest || typeof manifest.requires !== 'object' || manifest.requires === null) return undefined
    const req = manifest.requires as Record<string, unknown>
    const protocols = req.protocols
    if (typeof protocols !== 'object' || protocols === null || Array.isArray(protocols)) return undefined
    const analysis = (protocols as Record<string, unknown>)['marqdo.analysis']
    if (typeof analysis !== 'object' || analysis === null || Array.isArray(analysis)) return undefined
    const features = (analysis as Record<string, unknown>).features
    if (!Array.isArray(features) || !features.includes('marqdo.analysis.document_ast')) return undefined
    return {
      mode: 'cli-tool',
      bin: cli.bin,
      prefixArgs: ['knowledge'],
      env: { MARQDO_TOOL_HOME: toolHome, MARQDO_BIN: cli.bin },
      cliBin: cli.bin,
      toolHome,
    }
  }

  async #requireRunner(): Promise<ResolvedKnowledgeRunner> {
    const runner = await this.#resolveRunner()
    if (!runner) {
      throw new ProjectKnowledgeError(
        'knowledge.tool_unavailable',
        'marqdo-knowledge is not installed; install the official Knowledge Tool or configure MQDH_KNOWLEDGE_BIN',
      )
    }
    return runner
  }

  /** Compile (or explicitly rebuild) the project scope's `.marqdo/knowledge.sqlite` projection. */
  async compile(options: { readonly scope?: string | undefined; readonly rebuild?: boolean | undefined } = {}): Promise<
    ProjectKnowledgeCompileResult
  > {
    const resolved = await this.resolveScope(options.scope)
    const runner = await this.#requireRunner()
    const rebuild = options.rebuild === true
    const args = [...runner.prefixArgs, 'compile', resolved.root, ...(rebuild ? ['--rebuild'] : []), '--json']
    const run = await runProcess(runner.bin, args, {
      cwd: resolved.root,
      env: runner.env,
      limits: { timeoutMs: 300_000, maxOutputBytes: 4 * 1024 * 1024 },
    })
    if (run.exitCode !== 0) {
      return {
        ok: false,
        scope: resolved.scope,
        rebuild,
        current: false,
        snapshot_digest: null,
        tool_version: null,
        counts: { documents: 0, nodes: 0, edges: 0, search_units: 0, errors: 1, warnings: 0 },
        diagnostics: [],
        error: parseErrorEnvelope(run.stdout, run.stderr, run.exitCode ?? -1),
      }
    }
    const envelope = JSON.parse(run.stdout) as Record<string, unknown>
    const payload = (typeof envelope.payload === 'object' && envelope.payload !== null
      ? envelope.payload
      : {}) as Record<string, unknown>
    return {
      ok: envelope.success === true,
      scope: resolved.scope,
      rebuild,
      current: envelope.current === true,
      snapshot_digest: typeof envelope.snapshot_digest === 'string' ? envelope.snapshot_digest : null,
      tool_version: typeof envelope.tool_version === 'string' ? envelope.tool_version : null,
      counts: {
        documents: typeof payload.documents === 'number' ? payload.documents : 0,
        nodes: typeof payload.nodes === 'number' ? payload.nodes : 0,
        edges: typeof payload.edges === 'number' ? payload.edges : 0,
        search_units: typeof payload.search_units === 'number' ? payload.search_units : 0,
        errors: typeof payload.errors === 'number' ? payload.errors : 0,
        warnings: typeof payload.warnings === 'number' ? payload.warnings : 0,
      },
      diagnostics: parseDiagnostics(envelope.diagnostics),
      error: null,
    }
  }

  /** Scan local Markdown/Marqdo documents inside the explicit scope (read-only). */
  async #scanScopeDocs(scopeRoot: string): Promise<Map<string, IndexedLocalDoc>> {
    const workspace = this.#options.workspace()
    const files = await listRegularFiles(scopeRoot, { maxFiles: MAX_SCAN_FILES }).catch(() => [])
    const docs = new Map<string, IndexedLocalDoc>()
    for (const file of files) {
      const rel = toPosix(file.relative)
      if (rel.startsWith('.marqdo/') || rel.startsWith('.mqdh/') || rel.startsWith('.git/') || rel.startsWith('node_modules/')) {
        continue
      }
      const lower = rel.toLowerCase()
      if (!lower.endsWith('.md') && !lower.endsWith('.markdown')) continue
      if (file.size > MAX_SCAN_FILE_BYTES) continue
      const absolute = join(scopeRoot, rel)
      const text = await readFile(absolute, 'utf8').catch(() => undefined)
      if (text === undefined) continue
      const digest = await digestFile(absolute)
      const workspacePath = toPosix(relative(workspace, absolute))
      docs.set(rel, {
        relPath: rel,
        workspacePath,
        digest,
        text,
        headings: extractHeadings(text),
        links: extractMarkdownLinks(text),
      })
    }
    return docs
  }

  /** Classify one outgoing Markdown link from `sourceDoc` against the scanned scope & diagnostics. */
  #classifyLink(
    scopeRoot: string,
    sourceDoc: IndexedLocalDoc,
    link: RawMarkdownLink,
    docs: Map<string, IndexedLocalDoc>,
    diagnostics: readonly ProjectKnowledgeDiagnostic[],
  ): OutgoingDocumentLink {
    const workspace = this.#options.workspace()
    const span = { start: link.start, end: link.end }
    if (isExternalUri(link.rawTarget)) {
      return {
        label: link.label,
        raw_target: link.rawTarget,
        target_path: null,
        workspace_target_path: null,
        anchor: null,
        state: 'external',
        can_open: false,
        offline_read_only: true,
        reason: 'external link (read-only, offline by default; never fetched automatically)',
        line: link.line,
        span,
      }
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(link.rawTarget)) {
      return {
        label: link.label,
        raw_target: link.rawTarget,
        target_path: null,
        workspace_target_path: null,
        anchor: null,
        state: 'unverified',
        can_open: false,
        offline_read_only: true,
        reason: 'non-file URI scheme (unverified)',
        line: link.line,
        span,
      }
    }

    const { pathPart, anchor } = splitTargetAndAnchor(link.rawTarget)
    const sourceDir = dirname(join(scopeRoot, sourceDoc.relPath))
    const resolvedTarget = pathPart === ''
      ? join(scopeRoot, sourceDoc.relPath)
      : resolve(sourceDir, pathPart)

    // Check matching diagnostic from `marqdo-knowledge check` first.
    const matchingDiag = diagnostics.find(d => d.path === sourceDoc.relPath && d.span !== null
      && d.span.start <= link.end && d.span.end >= link.start)

    if (!isWithin(scopeRoot, resolvedTarget) || !isWithin(workspace, resolvedTarget)) {
      return {
        label: link.label,
        raw_target: link.rawTarget,
        target_path: null,
        workspace_target_path: null,
        anchor,
        state: 'out_of_scope',
        can_open: false,
        offline_read_only: false,
        reason: matchingDiag?.message || 'target resolves outside the selected project scope (refused)',
        line: link.line,
        span,
      }
    }

    const relTarget = toPosix(relative(scopeRoot, resolvedTarget))
    const wsTarget = toPosix(relative(workspace, resolvedTarget))
    const targetDoc = docs.get(relTarget)

    if (matchingDiag?.category === 'out_of_scope') {
      return {
        label: link.label,
        raw_target: link.rawTarget,
        target_path: null,
        workspace_target_path: null,
        anchor,
        state: 'out_of_scope',
        can_open: false,
        offline_read_only: false,
        reason: matchingDiag.message,
        line: link.line,
        span,
      }
    }
    if (matchingDiag?.category === 'ambiguous') {
      return {
        label: link.label,
        raw_target: link.rawTarget,
        target_path: relTarget,
        workspace_target_path: wsTarget,
        anchor,
        state: 'ambiguous',
        can_open: targetDoc !== undefined,
        offline_read_only: false,
        reason: matchingDiag.message,
        line: link.line,
        span,
      }
    }
    if (matchingDiag?.category === 'broken') {
      return {
        label: link.label,
        raw_target: link.rawTarget,
        target_path: relTarget,
        workspace_target_path: wsTarget,
        anchor,
        state: 'broken',
        can_open: false,
        offline_read_only: false,
        reason: matchingDiag.message,
        line: link.line,
        span,
      }
    }

    if (!targetDoc) {
      const ext = extname(relTarget).toLowerCase()
      const isDoc = ext === '.md' || ext === '.markdown' || ext === ''
      return {
        label: link.label,
        raw_target: link.rawTarget,
        target_path: relTarget,
        workspace_target_path: wsTarget,
        anchor,
        state: isDoc ? 'broken' : 'unverified',
        can_open: false,
        offline_read_only: false,
        reason: isDoc ? `target document not found in project scope: ${relTarget}` : `non-Markdown local target: ${relTarget}`,
        line: link.line,
        span,
      }
    }

    if (anchor !== null) {
      const matches = targetDoc.headings.filter(h => h.anchor === anchor || h.text === anchor)
      if (matches.length === 0) {
        return {
          label: link.label,
          raw_target: link.rawTarget,
          target_path: relTarget,
          workspace_target_path: wsTarget,
          anchor,
          state: 'broken',
          can_open: false,
          offline_read_only: false,
          reason: `document ${relTarget} has no heading/anchor "${anchor}"`,
          line: link.line,
          span,
        }
      }
      if (matches.length > 1) {
        return {
          label: link.label,
          raw_target: link.rawTarget,
          target_path: relTarget,
          workspace_target_path: wsTarget,
          anchor,
          state: 'ambiguous',
          can_open: true,
          offline_read_only: false,
          reason: `document ${relTarget} has ${String(matches.length)} headings matching "${anchor}"`,
          line: link.line,
          span,
        }
      }
    }

    return {
      label: link.label,
      raw_target: link.rawTarget,
      target_path: relTarget,
      workspace_target_path: wsTarget,
      anchor,
      state: 'resolved',
      can_open: true,
      offline_read_only: false,
      reason: anchor ? `resolved to ${relTarget}#${anchor}` : `resolved to ${relTarget}`,
      line: link.line,
      span,
    }
  }

  /** Compute non-destructive organization hints (body-link reachability excluding directory containment). */
  #computeOrganizationHints(
    scopeRoot: string,
    docs: Map<string, IndexedLocalDoc>,
    diagnostics: readonly ProjectKnowledgeDiagnostic[],
  ): {
    readonly entryDocument: string | null
    readonly hints: readonly OrganizationHint[]
    readonly linkCounts: {
      readonly broken: number
      readonly ambiguous: number
      readonly external: number
      readonly out_of_scope: number
      readonly unverified: number
    }
  } {
    const entryDocument = docs.has('index.mq.md')
      ? 'index.mq.md'
      : (docs.has('index.md') ? 'index.md' : null)

    const adjacency = new Map<string, Set<string>>()
    const incomingCount = new Map<string, number>()
    const outgoingCount = new Map<string, number>()
    for (const rel of docs.keys()) {
      adjacency.set(rel, new Set())
      incomingCount.set(rel, 0)
      outgoingCount.set(rel, 0)
    }

    let broken = 0
    let ambiguous = 0
    let external = 0
    let outOfScope = 0
    let unverified = 0

    for (const doc of docs.values()) {
      for (const link of doc.links) {
        const classified = this.#classifyLink(scopeRoot, doc, link, docs, diagnostics)
        if (classified.state === 'broken') broken++
        else if (classified.state === 'ambiguous') ambiguous++
        else if (classified.state === 'external') external++
        else if (classified.state === 'out_of_scope') outOfScope++
        else if (classified.state === 'unverified') unverified++

        if (classified.target_path && classified.target_path !== doc.relPath && docs.has(classified.target_path)) {
          if (classified.state === 'resolved' || classified.state === 'ambiguous') {
            adjacency.get(doc.relPath)?.add(classified.target_path)
            outgoingCount.set(doc.relPath, (outgoingCount.get(doc.relPath) ?? 0) + 1)
            incomingCount.set(classified.target_path, (incomingCount.get(classified.target_path) ?? 0) + 1)
          }
        }
      }
    }

    const reachable = new Set<string>()
    if (entryDocument !== null) {
      const queue = [entryDocument]
      reachable.add(entryDocument)
      while (queue.length > 0) {
        const current = queue.shift()
        if (current === undefined) break
        for (const next of adjacency.get(current) ?? []) {
          if (!reachable.has(next)) {
            reachable.add(next)
            queue.push(next)
          }
        }
      }
    }

    const hints: OrganizationHint[] = []
    for (const [rel, doc] of [...docs.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en'))) {
      if (rel === entryDocument) continue
      const inDeg = incomingCount.get(rel) ?? 0
      const outDeg = outgoingCount.get(rel) ?? 0
      if (inDeg === 0 && outDeg === 0) {
        const message = `Standalone document "${rel}" has no inter-document body references`
          + ' (allowed if intentional; author review required before linking).'
        hints.push({
          kind: 'unlinked_document',
          path: rel,
          workspace_path: doc.workspacePath,
          advisory: true,
          auto_write: false,
          message,
        })
      } else if (entryDocument !== null && !reachable.has(rel)) {
        hints.push({
          kind: 'unreachable_from_entry',
          path: rel,
          workspace_path: doc.workspacePath,
          advisory: true,
          auto_write: false,
          message: `Document "${rel}" is not reachable from ${entryDocument} along body references (excluding directory containment).`,
        })
      }
    }

    return {
      entryDocument,
      hints,
      linkCounts: { broken, ambiguous, external, out_of_scope: outOfScope, unverified },
    }
  }

  /** Run read-only `marqdo-knowledge check` plus non-destructive link/organization audit. */
  async check(options: { readonly scope?: string | undefined } = {}): Promise<ProjectKnowledgeCheckResult> {
    const resolved = await this.resolveScope(options.scope)
    const runner = await this.#requireRunner()
    const run = await runProcess(runner.bin, [...runner.prefixArgs, 'check', resolved.root, '--json'], {
      cwd: resolved.root,
      env: runner.env,
      limits: { timeoutMs: 120_000, maxOutputBytes: 4 * 1024 * 1024 },
    })

    let envelope: Record<string, unknown> | undefined
    try {
      const parsed = JSON.parse(run.stdout) as Record<string, unknown>
      if (parsed.schema === 'marqdo.knowledge.result') envelope = parsed
    } catch {
      envelope = undefined
    }

    const docs = await this.#scanScopeDocs(resolved.root)

    if (!envelope) {
      const err = parseErrorEnvelope(run.stdout, run.stderr, run.exitCode ?? -1)
      const org = this.#computeOrganizationHints(resolved.root, docs, [])
      return {
        ok: false,
        scope: resolved.scope,
        database: 'error',
        current: false,
        snapshot_digest: null,
        database_snapshot_digest: null,
        tool_version: null,
        entry_document: org.entryDocument,
        counts: {
          documents: docs.size,
          errors: 1,
          warnings: 0,
          broken_links: org.linkCounts.broken,
          ambiguous_links: org.linkCounts.ambiguous,
          external_links: org.linkCounts.external,
          out_of_scope_links: org.linkCounts.out_of_scope,
          unverified_links: org.linkCounts.unverified,
        },
        diagnostics: [],
        organization_hints: org.hints,
        error: err,
      }
    }

    const payload = (typeof envelope.payload === 'object' && envelope.payload !== null
      ? envelope.payload
      : {}) as Record<string, unknown>
    const rawDb = payload.database
    const database: 'current' | 'stale' | 'absent' | 'error' = rawDb === 'current' || rawDb === 'stale' || rawDb === 'absent'
      ? rawDb
      : 'error'
    const diagnostics = parseDiagnostics(envelope.diagnostics)
    const org = this.#computeOrganizationHints(resolved.root, docs, diagnostics)

    return {
      ok: envelope.success === true && run.exitCode === 0,
      scope: resolved.scope,
      database,
      current: envelope.current === true,
      snapshot_digest: typeof envelope.snapshot_digest === 'string' ? envelope.snapshot_digest : null,
      database_snapshot_digest: typeof payload.database_snapshot_digest === 'string' ? payload.database_snapshot_digest : null,
      tool_version: typeof envelope.tool_version === 'string' ? envelope.tool_version : null,
      entry_document: org.entryDocument,
      counts: {
        documents: typeof payload.documents === 'number' ? payload.documents : docs.size,
        errors: typeof payload.errors === 'number' ? payload.errors : 0,
        warnings: typeof payload.warnings === 'number' ? payload.warnings : 0,
        broken_links: org.linkCounts.broken,
        ambiguous_links: org.linkCounts.ambiguous,
        external_links: org.linkCounts.external,
        out_of_scope_links: org.linkCounts.out_of_scope,
        unverified_links: org.linkCounts.unverified,
      },
      diagnostics,
      organization_hints: org.hints,
      error: null,
    }
  }

  /** Verify a Knowledge callable hit against live CLI Analysis 3 for exact signature & digest. */
  async #verifyCallableFromAnalysis(
    workspaceRelPath: string,
    functionIdOrName: string,
  ): Promise<VerifiedCallableCandidate | null> {
    if (!workspaceRelPath.toLowerCase().endsWith('.mq.md')) return null
    let checked: CheckedDocument
    try {
      checked = await this.#options.checkDocument(workspaceRelPath)
    } catch {
      return null
    }
    const stripped = functionIdOrName.includes('::')
      ? functionIdOrName.slice(functionIdOrName.lastIndexOf('::') + 2)
      : functionIdOrName
    const fn = checked.analysis.functions.find(candidate => candidate.id === functionIdOrName
      || qualifiedFunctionName(candidate) === stripped
      || candidate.localName === stripped)
    if (!fn) return null
    const qualified = qualifiedFunctionName(fn)
    const sourceAbs = join(this.#options.workspace(), workspaceRelPath)
    const sourceText = await readFile(sourceAbs, 'utf8').catch(() => '')
    const docSummary = extractSectionSummary(sourceText, fn.span?.start ?? null, fn.span?.end ?? null)
    const concreteEffects = fn.effects
      .map(e => e.trim().toLowerCase())
      .filter(e => e !== '' && e !== 'pure' && e !== 'none' && e !== 'unknown')
    const span = `${String(fn.span?.start ?? 0)}-${String(fn.span?.end ?? 0)}`
    return {
      target: `${workspaceRelPath}#${qualified}`,
      workspace_candidate_id: `workspace:${workspaceRelPath}#${span}@${checked.sourceDigest}`,
      relative_path: workspaceRelPath,
      qualified_name: qualified,
      signature: formatSignature(fn),
      param_schema: functionParamsJsonSchema(fn),
      defaults: functionDefaultsMap(fn),
      effects: fn.effects,
      source_digest: checked.sourceDigest,
      analysis_digest: checked.analysis.digest,
      doc_summary: docSummary,
      recommended_mode: concreteEffects.length === 0 ? 'pure' : 'project',
    }
  }

  /** Query the compiled project knowledge projection (offline, read-only). */
  async query(options: {
    readonly scope?: string | undefined
    readonly query: string
    readonly exact?: boolean | undefined
    readonly kind?: string | undefined
    readonly relation?: string | undefined
    readonly reverse?: boolean | undefined
    readonly depth?: number | undefined
    readonly limit?: number | undefined
    readonly slice?: 'document' | 'execution' | 'hybrid' | undefined
    readonly snapshot?: boolean | undefined
  }): Promise<ProjectKnowledgeQueryResult> {
    const queryText = options.query.trim()
    if (queryText === '' || queryText.length > 500) {
      throw new ProjectKnowledgeError('knowledge.invalid_query', 'query must be 1..500 characters')
    }
    const resolved = await this.resolveScope(options.scope)
    const runner = await this.#requireRunner()
    const limit = Math.max(1, Math.min(options.limit ?? 12, 50))
    const args: string[] = [
      ...runner.prefixArgs,
      'query',
      queryText,
      '--root', resolved.root,
      '--format', 'json',
      '--limit', String(limit),
    ]
    if (options.exact === true) args.push('--exact')
    if (options.kind && options.kind.trim() !== '') args.push('--kind', options.kind.trim())
    if (options.relation && options.relation.trim() !== '') args.push('--relation', options.relation.trim())
    if (options.reverse === true) args.push('--reverse')
    if (options.depth !== undefined && Number.isInteger(options.depth) && options.depth >= 0 && options.depth <= 6) {
      args.push('--depth', String(options.depth))
    }
    if (options.slice) args.push('--slice', options.slice)
    if (options.snapshot === true) args.push('--snapshot')

    const run = await runProcess(runner.bin, args, {
      cwd: resolved.root,
      env: runner.env,
      limits: { timeoutMs: 120_000, maxOutputBytes: 4 * 1024 * 1024 },
    })

    if (run.exitCode !== 0) {
      const err = parseErrorEnvelope(run.stdout, run.stderr, run.exitCode ?? -1)
      return {
        ok: false,
        scope: resolved.scope,
        query: queryText,
        current: false,
        stale: err.code === 'knowledge.database_stale',
        missing: err.code === 'knowledge.database_missing',
        snapshot_digest: null,
        tool_version: null,
        channels: [],
        truncated: false,
        hits: [],
        diagnostics: [],
        error: err,
      }
    }

    const envelope = JSON.parse(run.stdout) as Record<string, unknown>
    const workspace = this.#options.workspace()
    const rawHits = Array.isArray(envelope.hits) ? envelope.hits : []
    const hits: ProjectKnowledgeHit[] = []

    for (const raw of rawHits.slice(0, limit)) {
      if (typeof raw !== 'object' || raw === null) continue
      const hit = raw as Record<string, unknown>
      const sourceRec = (typeof hit.source === 'object' && hit.source !== null ? hit.source : {}) as Record<string, unknown>
      const relPath = typeof sourceRec.path === 'string' ? toPosix(sourceRec.path) : ''
      if (relPath === '') continue
      const absPath = resolve(resolved.root, relPath)
      if (!isWithin(resolved.root, absPath) || !isWithin(workspace, absPath)) continue
      const workspacePath = toPosix(relative(workspace, absPath))
      const sourceSpanRec = (typeof sourceRec.span === 'object' && sourceRec.span !== null
        ? sourceRec.span
        : undefined) as Record<string, unknown> | undefined
      const sourceSpan = sourceSpanRec && typeof sourceSpanRec.start === 'number' && typeof sourceSpanRec.end === 'number'
        ? { start: sourceSpanRec.start, end: sourceSpanRec.end }
        : null

      const locRec = (typeof hit.location === 'object' && hit.location !== null ? hit.location : {}) as Record<string, unknown>
      const locPath = Array.isArray(locRec.path) ? locRec.path.filter((p): p is string => typeof p === 'string') : []
      const anchors = Array.isArray(locRec.anchors) ? locRec.anchors.filter((a): a is string => typeof a === 'string') : []
      const primaryAnchor = anchors[0] ?? null

      const evRec = (typeof hit.evidence === 'object' && hit.evidence !== null ? hit.evidence : {}) as Record<string, unknown>
      const matches = Array.isArray(hit.matches)
        ? hit.matches.flatMap((m) => {
          if (typeof m !== 'object' || m === null) return []
          const mr = m as Record<string, unknown>
          return typeof mr.channel === 'string' && typeof mr.field === 'string'
            ? [{ channel: mr.channel, field: mr.field }]
            : []
        })
        : []

      const kind = typeof hit.kind === 'string' ? hit.kind : 'section'
      const title = typeof hit.title === 'string' ? hit.title : relPath
      const anchorPart = primaryAnchor ? `#${primaryAnchor}` : ''
      const locSuffix = locPath.length > 0 ? ` (${locPath.join(' / ')})` : ''
      const disambiguatedLabel = `${relPath}${anchorPart}${locSuffix}`

      let callable: VerifiedCallableCandidate | null = null
      const rawCallable = hit.callable ?? null
      if (kind === 'function' && typeof rawCallable === 'object' && rawCallable !== null) {
        const callableRec = rawCallable as Record<string, unknown>
        const fnId = typeof callableRec.function_id === 'string' ? callableRec.function_id : title
        callable = await this.#verifyCallableFromAnalysis(workspacePath, fnId)
      }

      const sourceDigest = typeof sourceRec.digest === 'string' ? sourceRec.digest : ''
      const spanPart = sourceSpan ? `#${String(sourceSpan.start)}-${String(sourceSpan.end)}` : '#0-0'
      const workspaceCandidateId = `workspace:${workspacePath}${spanPart}${sourceDigest ? `@${sourceDigest}` : ''}`
      hits.push({
        id: typeof hit.id === 'string' ? hit.id : `${relPath}#${title}`,
        workspace_candidate_id: workspaceCandidateId,
        kind,
        title,
        disambiguated_label: disambiguatedLabel,
        snippet: typeof hit.snippet === 'string' ? hit.snippet.slice(0, MAX_SNIPPET_CHARS) : '',
        score: typeof hit.score === 'number' ? hit.score : null,
        source: {
          path: relPath,
          workspace_path: workspacePath,
          digest: typeof sourceRec.digest === 'string' ? sourceRec.digest : '',
          span: sourceSpan,
        },
        location: {
          path: locPath,
          anchors,
          primary_anchor: primaryAnchor,
          level: typeof locRec.level === 'number' ? locRec.level : null,
          mode: typeof locRec.mode === 'string' ? locRec.mode : null,
          unit_id: typeof locRec.unit_id === 'string' ? locRec.unit_id : null,
          unit_kind: typeof locRec.unit_kind === 'string' ? locRec.unit_kind : null,
        },
        evidence: {
          snapshot_digest: typeof evRec.snapshot_digest === 'string' ? evRec.snapshot_digest : null,
          source_digest: typeof evRec.source_digest === 'string' ? evRec.source_digest : null,
          status: typeof evRec.status === 'string' ? evRec.status : 'unknown',
        },
        matches,
        callable,
        raw_callable: rawCallable,
      })
    }

    return {
      ok: envelope.success === true,
      scope: resolved.scope,
      query: queryText,
      current: envelope.current === true,
      stale: envelope.current === false,
      missing: false,
      snapshot_digest: typeof envelope.snapshot_digest === 'string' ? envelope.snapshot_digest : null,
      tool_version: typeof envelope.tool_version === 'string' ? envelope.tool_version : null,
      channels: Array.isArray(envelope.channels) ? envelope.channels.filter((c): c is string => typeof c === 'string') : [],
      truncated: envelope.truncated === true,
      hits,
      diagnostics: parseDiagnostics(envelope.diagnostics),
      error: null,
    }
  }

  /**
   * Compute outgoing links, reverse references (backlinks), verified callable candidates,
   * and document diagnostics for the Reader outer navigation layer.
   */
  async documentLinks(options: { readonly scope?: string | undefined; readonly path: string }): Promise<ProjectDocumentLinksResult> {
    const resolved = await this.resolveScope(options.scope)
    const rawPath = options.path.trim()
    if (rawPath === '' || isAbsolute(rawPath) || /^[A-Za-z]:/.test(rawPath) || rawPath.includes('\0')) {
      throw new ProjectKnowledgeError('knowledge.out_of_scope', `document path must be scope-relative: ${rawPath}`)
    }
    const workspace = this.#options.workspace()
    const absTarget = resolve(resolved.root, rawPath)
    if (!isWithin(resolved.root, absTarget) || !isWithin(workspace, absTarget)) {
      throw new ProjectKnowledgeError('knowledge.out_of_scope', `refusing to open out-of-scope path: ${rawPath}`)
    }
    const info = await lstat(absTarget).catch(() => undefined)
    if (!info || !info.isFile() || info.isSymbolicLink()) {
      throw new ProjectKnowledgeError('knowledge.source_missing', `document is missing or not a regular file: ${rawPath}`)
    }
    const relPath = toPosix(relative(resolved.root, absTarget))
    const checkResult = await this.check({ scope: resolved.scope }).catch(() => undefined)
    const diagnostics = checkResult?.diagnostics ?? []
    const docs = await this.#scanScopeDocs(resolved.root)
    const currentDoc = docs.get(relPath)
    if (!currentDoc) {
      throw new ProjectKnowledgeError('knowledge.source_missing', `document is not a readable Markdown/Marqdo file: ${relPath}`)
    }

    const outgoing = currentDoc.links.map(link => this.#classifyLink(resolved.root, currentDoc, link, docs, diagnostics))

    // Compute incoming backlinks from other documents in the project scope.
    const backlinks: IncomingDocumentLink[] = []
    for (const other of docs.values()) {
      if (other.relPath === relPath) continue
      for (const link of other.links) {
        const classified = this.#classifyLink(resolved.root, other, link, docs, diagnostics)
        if (classified.target_path === relPath && (classified.state === 'resolved' || classified.state === 'ambiguous')) {
          backlinks.push({
            source_path: other.relPath,
            workspace_source_path: other.workspacePath,
            source_digest: other.digest,
            source_section: link.sectionHeading,
            source_anchor: link.sectionAnchor,
            target_anchor: classified.anchor,
            label: link.label,
            line: link.line,
            snippet: link.snippet,
            via: checkResult?.database === 'current' ? 'knowledge-index' : 'source-scan',
          })
        }
      }
    }

    // Discover related callable functions via Knowledge index (`--kind function --relation references --depth 1`)
    // and direct outgoing links to `.mq.md` functions, always verified through CLI Analysis 3.
    const callableMap = new Map<string, VerifiedCallableCandidate>()
    if (checkResult?.database === 'current') {
      const seedTerms = new Set<string>()
      for (const heading of currentDoc.headings.slice(0, 6)) {
        if (heading.anchor.length >= 2) seedTerms.add(heading.anchor)
      }
      for (const term of seedTerms) {
        const q = await this.query({
          scope: resolved.scope,
          query: term,
          kind: 'function',
          relation: 'references',
          depth: 1,
          limit: 8,
        }).catch(() => undefined)
        if (!q || !q.ok) continue
        for (const hit of q.hits) {
          if (hit.callable) callableMap.set(hit.callable.target, hit.callable)
        }
      }
    }
    for (const link of outgoing) {
      if (link.state === 'resolved' && link.workspace_target_path?.toLowerCase().endsWith('.mq.md') && link.anchor) {
        const verified = await this.#verifyCallableFromAnalysis(link.workspace_target_path, link.anchor)
        if (verified) callableMap.set(verified.target, verified)
      }
    }
    if (currentDoc.workspacePath.toLowerCase().endsWith('.mq.md')) {
      const checked = await this.#options.checkDocument(currentDoc.workspacePath).catch(() => undefined)
      if (checked) {
        for (const fn of checked.analysis.functions) {
          const verified = await this.#verifyCallableFromAnalysis(currentDoc.workspacePath, qualifiedFunctionName(fn))
          if (verified) callableMap.set(verified.target, verified)
        }
      }
    }

    return {
      scope: resolved.scope,
      document: {
        path: currentDoc.relPath,
        workspace_path: currentDoc.workspacePath,
        digest: currentDoc.digest,
        headings: currentDoc.headings,
      },
      database: checkResult?.database ?? 'absent',
      outgoing,
      backlinks,
      callable_candidates: [...callableMap.values()],
      diagnostics: diagnostics.filter(d => d.path === null || d.path === relPath),
      organization_hints: (checkResult?.organization_hints ?? []).filter(h => h.path === relPath),
    }
  }

  /**
   * Save a user-reviewed execution outcome into the private `运行成果` knowledge collection,
   * preserving exact source digest, Analysis digest, rule reference and run evidence id.
   */
  async saveReviewedOutcome(input: {
    readonly runId: string
    readonly title: string
    readonly applicability: string
    readonly ruleSource?: string | undefined
    readonly notes?: string | undefined
  }): Promise<{ readonly collection: KnowledgeCollection; readonly imported: readonly KnowledgeSource[] }> {
    const workspace = this.#options.workspace()
    const record = await this.#options.evidence.read(input.runId, workspace)
    if (!record) {
      throw new ProjectKnowledgeError('knowledge.evidence_missing', `unknown run evidence: ${input.runId}`)
    }
    const ev = record
    if (ev.status !== 'completed' || ev.observation.violations.length > 0) {
      throw new ProjectKnowledgeError(
        'knowledge.evidence_incomplete',
        `only completed runs without violations can be saved as reviewed outcomes (status=${ev.status})`,
      )
    }
    return await this.#options.knowledge.saveOutcome({
      title: input.title,
      applicability: input.applicability,
      notes: input.notes,
      source: {
        document: ev.document,
        documentDigest: ev.document_digest,
        analysisDigest: ev.analysis_digest,
        functionName: ev.function_name,
        runId: ev.run_id,
        evidenceId: ev.run_id,
        valueRender: ev.result.value_render,
        mode: ev.mode,
        environmentId: ev.environment_id,
        ruleSource: input.ruleSource ?? null,
      },
    })
  }

  /**
   * Audit saved outcomes in private collections against current workspace files so
   * historical outcomes retain their recorded provenance and are never mistaken
   * for current-version evidence when the source changes.
   */
  async auditOutcomes(): Promise<readonly OutcomeFreshnessAudit[]> {
    const collections = await this.#options.knowledge.collections()
    const outcomeCollection = collections.find(c => c.name === '运行成果')
    if (!outcomeCollection) return []
    const workspace = this.#options.workspace()
    const results: OutcomeFreshnessAudit[] = []

    for (const source of outcomeCollection.sources) {
      const read = await this.#options.knowledge.read({
        collection: outcomeCollection.id,
        relPath: source.relPath,
        maxBytes: 32 * 1024,
      }).catch(() => undefined)
      if (!read) continue
      const extractField = (label: string): string | null => {
        const match = new RegExp(`^-\\s*${label}：\`([^\`]+)\``, 'm').exec(read.text)
        return match?.[1] ?? null
      }
      const recordedDocument = extractField('文稿')
      const recordedDigest = extractField('文稿摘要')
      const recordedAnalysis = extractField('Analysis')
      const recordedRunId = extractField('run')
      const recordedRuleSource = extractField('规则依据')

      if (!recordedDocument || !recordedDigest) {
        results.push({
          collection_id: outcomeCollection.id,
          rel_path: source.relPath,
          title: source.title,
          recorded_document: recordedDocument,
          recorded_digest: recordedDigest,
          recorded_analysis_digest: recordedAnalysis,
          recorded_run_id: recordedRunId,
          recorded_rule_source: recordedRuleSource,
          current_digest: null,
          status: 'untracked',
          note: 'saved note has no recorded workspace document digest',
        })
        continue
      }

      const absDoc = resolve(workspace, normalize(recordedDocument))
      let currentDigest: string | null = null
      if (isWithin(workspace, absDoc)) {
        const info = await lstat(absDoc).catch(() => undefined)
        if (info && info.isFile() && !info.isSymbolicLink()) {
          currentDigest = await digestFile(absDoc).catch(() => null)
        }
      }

      if (currentDigest === null) {
        results.push({
          collection_id: outcomeCollection.id,
          rel_path: source.relPath,
          title: source.title,
          recorded_document: recordedDocument,
          recorded_digest: recordedDigest,
          recorded_analysis_digest: recordedAnalysis,
          recorded_run_id: recordedRunId,
          recorded_rule_source: recordedRuleSource,
          current_digest: null,
          status: 'source_missing',
          note: `historical outcome for ${recordedDocument} (${recordedDigest}); source file is no longer present in the current workspace`,
        })
      } else if (currentDigest !== recordedDigest) {
        results.push({
          collection_id: outcomeCollection.id,
          rel_path: source.relPath,
          title: source.title,
          recorded_document: recordedDocument,
          recorded_digest: recordedDigest,
          recorded_analysis_digest: recordedAnalysis,
          recorded_run_id: recordedRunId,
          recorded_rule_source: recordedRuleSource,
          current_digest: currentDigest,
          status: 'historical_stale',
          note: `historical outcome retains recorded source digest ${recordedDigest},`
            + ` differing from current ${currentDigest}; must NOT be treated as current-version evidence`,
        })
      } else {
        results.push({
          collection_id: outcomeCollection.id,
          rel_path: source.relPath,
          title: source.title,
          recorded_document: recordedDocument,
          recorded_digest: recordedDigest,
          recorded_analysis_digest: recordedAnalysis,
          recorded_run_id: recordedRunId,
          recorded_rule_source: recordedRuleSource,
          current_digest: currentDigest,
          status: 'current',
          note: 'recorded source digest matches current workspace document',
        })
      }
    }

    return results
  }

  /** Whether a workspace-relative scope has a compiled `.marqdo/knowledge.sqlite` projection. */
  async hasDatabase(scope?: string): Promise<boolean> {
    const resolved = await this.resolveScope(scope)
    const dbPath = join(resolved.root, '.marqdo', 'knowledge.sqlite')
    assertWithin(resolved.root, dbPath)
    const info = await lstat(dbPath).catch(() => undefined)
    return Boolean(info && info.isFile() && !info.isSymbolicLink())
  }

  /** List candidate project scope directories (workspace root + top-level dirs containing Markdown). */
  async scopes(): Promise<readonly string[]> {
    const workspace = this.#options.workspace()
    const found = new Set<string>(['.'])
    const files = await listRegularFiles(workspace, { maxFiles: 300 }).catch(() => [])
    for (const file of files) {
      const rel = toPosix(file.relative)
      if (rel.startsWith('.marqdo/') || rel.startsWith('.mqdh/') || rel.startsWith('.git/') || rel.startsWith('node_modules/')) {
        continue
      }
      if (!rel.toLowerCase().endsWith('.md')) continue
      const firstSlash = rel.indexOf('/')
      if (firstSlash > 0) {
        const dir = rel.slice(0, firstSlash)
        if (await isDirectory(join(workspace, dir))) found.add(dir)
      }
    }
    return [...found].sort((a, b) => a.localeCompare(b, 'en'))
  }
}
