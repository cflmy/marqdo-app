/**
 * Product runtime shared by the model tools and the `/mqdh` workbench.
 *
 * One runtime owns the resolved home, workspace, ecosystem manager, knowledge
 * manager, evidence store and the CLI adapter cache. The Cordis plugin provides
 * it as `ctx.mqdhRuntime` so the Web half uses the same state as the tools.
 *
 * @module @marqdo/mqdh-harness/runtime
 */

import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { digestFile, isWithin, readJson, readText } from './core/fsx.ts'
import { ensureMdhHome, resolveMdhHome } from './core/home.ts'
import type { MdhLayout } from './core/home.ts'
import { EcosystemManager } from './ecosystem/manager.ts'
import type { EcosystemStatus } from './ecosystem/manager.ts'
import { EvidenceStore } from './execution/evidence.ts'
import { ScopeError, ScopedStepStore } from './execution/scope.ts'
import type { ScopedStepRecord } from './execution/scope.ts'
import { ReaderService } from './reader/service.ts'
import type { ReaderSourceText, ReaderStatus } from './reader/service.ts'
import type { ReaderPackage, ReaderViewTool } from './reader/contract.ts'
import type { RunEvidence, RunRecord } from './execution/evidence.ts'
import { grantArguments, MarqdoCli } from './execution/cli.ts'
import type { CheckedDocument, ExecutedDocument, Grants, SandboxMode } from './execution/cli.ts'
import { formatSignature } from './execution/analysis.ts'
import type { AnalysisFunction } from './execution/analysis.ts'
import { functionDefaultsMap, functionParamsJsonSchema, qualifiedFunctionName } from './execution/call-adapter.ts'
import { extractSectionSummary, FunctionToolRegistry } from './execution/function-tools.ts'
import { KnowledgeManager } from './knowledge/manager.ts'
import { ProjectKnowledgeWorkbench } from './knowledge/project.ts'
import { readProjectDependencies } from './ecosystem/project.ts'
import type { ProjectDependencyStatus } from './ecosystem/project.ts'
import { EgressClient } from './network/client.ts'
import { MarketIndexService } from './market/index.ts'
import { CapabilityStore } from './market/capabilities.ts'
import type { CapabilityView, VisibleCapability } from './market/capabilities.ts'
import { BootstrapManager } from './bootstrap/manager.ts'
import { DiagnosticsStore } from './diagnostics/store.ts'
import type { DiagnosticIdentity } from './diagnostics/store.ts'
import { AppUpdater } from './distribution/updater.ts'
import type { UpdateState } from './distribution/updater.ts'
import { targetTriple } from './platform/detect.ts'
import { APP_VERSION } from './version.ts'
import type { KnowledgeSearchResult } from './knowledge/manager.ts'
import { ensureWorkspace, listDocuments, resolveDocument } from './workspace.ts'
import { DevWorkbenchService } from './dev/service.ts'

/** Product configuration accepted from the profile row. */
export interface MdhConfig {
  /** Application home; defaults to `$MQDH_HOME` or the XDG data directory. */
  home?: string
  /** Task workspace; defaults to `$MQDH_WORKSPACE` or `MQDH_HOME/workspaces/default`. */
  workspace?: string
  /** Extra non-loopback authorities admitted by the `/mqdh` API fence. */
  trustedHosts?: string[]
  /** The listener bind address, when the deployment binds a concrete literal. */
  bindHost?: string
  /** Upper bound for one Marqdo execution. */
  maxRunMs?: number
}

/** One function candidate returned by `marqdo_find`. */
export interface FunctionCandidate {
  readonly id: string
  readonly kind: 'function' | 'document' | 'tool' | 'stdlib' | 'ext'
  readonly title: string
  readonly signature: string | null
  readonly location: string
  readonly summary: string
  readonly availability: 'available' | 'unavailable'
  readonly source: 'analysis' | 'knowledge' | 'ecosystem'
  readonly target?: string | undefined
  readonly effects?: readonly string[] | undefined
  readonly param_schema?: Record<string, unknown> | undefined
  readonly defaults?: Record<string, unknown> | undefined
  readonly doc_summary?: string | undefined
}

/** Result of reading an exact candidate. */
export interface ReadResult {
  readonly id: string
  readonly kind: string
  readonly source_ref: string
  readonly digest: string
  readonly start: number
  readonly end: number
  readonly text: string
  readonly truncated: boolean
}

/** Aggregate status shown to models and the workbench. */
export interface MdhStatus {
  readonly home: string
  workspace: string
  readonly ecosystem: EcosystemStatus
  readonly market: { readonly entries: number; readonly installed: number; readonly enabled: number }
  readonly knowledge: { readonly collections: number; readonly sources: number; readonly enabled: number }
  readonly privacy: { readonly telemetry: false; readonly sessionUpload: false; readonly pluginInstall: false }
  readonly platform: string
  readonly node: string
  /** Persisted application update view (no network check on read). */
  readonly update: UpdateState
}

/** Resolve one CLI path override safely. */
async function overrideCli(): Promise<{ bin: string; version?: string | undefined; sourceSha?: string | undefined } | undefined> {
  const bin = process.env.MQDH_CLI_BIN?.trim()
  if (!bin) return undefined
  if (!isAbsolute(bin)) throw new Error('MQDH_CLI_BIN must be absolute')
  await stat(bin)
  return { bin, sourceSha: process.env.MQDH_CLI_SOURCE_SHA }
}

/** The product runtime. */
export class MdhRuntime {
  readonly config: MdhConfig
  readonly layout: MdhLayout
  workspace: string
  readonly ecosystem: EcosystemManager
  readonly market: MarketIndexService
  readonly capabilities: CapabilityStore
  readonly network: EgressClient
  readonly diagnostics: DiagnosticsStore
  readonly bootstrap: BootstrapManager
  readonly updater: AppUpdater
  readonly knowledge: KnowledgeManager
  readonly projectKnowledge: ProjectKnowledgeWorkbench
  readonly reader: ReaderService
  readonly evidence: EvidenceStore
  readonly scopes: ScopedStepStore
  readonly dev: DevWorkbenchService
  readonly functionTools: FunctionToolRegistry
  readonly #cliCache = new Map<string, { cli: MarqdoCli }>()
  readonly #analysisCache = new Map<string, CheckedDocument>()

  private constructor(config: MdhConfig, layout: MdhLayout, workspace: string, network: EgressClient) {
    this.config = config
    this.layout = layout
    this.workspace = workspace
    this.network = network
    this.ecosystem = new EcosystemManager(layout, network)
    this.market = new MarketIndexService(layout, network)
    this.capabilities = new CapabilityStore({
      layout,
      network,
      market: this.market,
      cli: () => this.cli(),
      toolHome: async () => {
        const environment = await this.ecosystem.current()
        return environment ? join(layout.environments, environment.id, environment.tool_home) : undefined
      },
      workspace: () => this.workspace,
    })
    this.diagnostics = new DiagnosticsStore({
      layout,
      network,
      identity: () => this.identity(),
      workspace: () => this.workspace,
    })
    this.bootstrap = new BootstrapManager(this, { reporter: this.diagnostics })
    this.updater = new AppUpdater({
      layout,
      network,
      cliVersion: async () => (await this.ecosystem.current())?.version ?? null,
    })
    this.evidence = new EvidenceStore(layout.runs)
    this.scopes = new ScopedStepStore(join(layout.evidence, 'scopes'))
    this.dev = new DevWorkbenchService({
      workspace: () => this.workspace,
      cli: () => this.cli(),
    })
    this.functionTools = new FunctionToolRegistry({
      workspace: () => this.workspace,
      check: relativePath => this.check(relativePath),
    })
    this.knowledge = new KnowledgeManager({
      layout,
      cli: () => this.cli(),
      toolHome: async () => {
        const environment = await this.ecosystem.current()
        return environment ? join(this.layout.environments, environment.id, environment.tool_home) : undefined
      },
    })
    this.projectKnowledge = new ProjectKnowledgeWorkbench({
      workspace: () => this.workspace,
      cli: () => this.cli(),
      toolHome: async () => {
        const environment = await this.ecosystem.current()
        return environment ? join(this.layout.environments, environment.id, environment.tool_home) : undefined
      },
      checkDocument: relativePath => this.check(relativePath),
      knowledge: this.knowledge,
      evidence: this.evidence,
    })
    this.reader = new ReaderService({
      layout,
      cli: () => this.cli(),
      toolHome: async () => {
        const environment = await this.ecosystem.current()
        return environment ? join(layout.environments, environment.id, environment.tool_home) : undefined
      },
      viewTool: () => this.#viewTool(),
      workspace: () => this.workspace,
      knowledgeSource: async (collection, path) => {
        const source = await this.knowledge.sourcePath(collection, path)
        if (source === undefined) return undefined
        return {
          kind: 'knowledge',
          collection,
          root: source.root,
          relative: source.relative,
          absolute: source.absolute,
          digest: source.digest,
          title: source.title,
        }
      },
    })
  }

  /**
   * Create the runtime: resolve the home, create the layout and workspace, and
   * return the shared managers. No network access and no environment install.
   */
  static async create(config: MdhConfig = {}): Promise<MdhRuntime> {
    const home = resolveMdhHome(config.home)
    const layout = await ensureMdhHome(home)
    const workspace = await ensureWorkspace(layout, config.workspace)
    const network = await EgressClient.open(layout)
    return new MdhRuntime(config, layout, workspace, network)
  }

  /** Configured workspace override applied at runtime (Web settings). */
  setWorkspace(workspace: string): void {
    if (!isAbsolute(workspace)) throw new Error('workspace must be an absolute path')
    this.workspace = resolve(workspace)
  }

  /** The installed CLI, when an environment exists or an override is configured. */
  async cli(sessionId?: string | null): Promise<MarqdoCli | undefined> {
    const override = await overrideCli()
    const environment = await this.ecosystem.resolveForSession(sessionId)
    const bin = override?.bin ?? (environment ? join(this.layout.environments, environment.id, environment.cli_path) : undefined)
    if (!bin) return undefined
    const cached = this.#cliCache.get(bin)
    if (cached) return cached.cli
    const cli = new MarqdoCli({
      bin,
      workspace: this.workspace,
      tmp: this.layout.tmp,
      version: override?.version ?? environment?.version,
      sourceSha: override?.sourceSha ?? environment?.source_sha ?? undefined,
    })
    this.#cliCache.set(bin, { cli })
    return cli
  }

  /** Resolve the Tool home asynchronously and cache a CLI first. */
  async prepareCli(sessionId?: string | null): Promise<{ cli: MarqdoCli; toolHome: string } | undefined> {
    const cli = await this.cli(sessionId)
    const environment = await this.ecosystem.resolveForSession(sessionId)
    if (!cli || !environment) return undefined
    return { cli, toolHome: join(this.layout.environments, environment.id, environment.tool_home) }
  }

  /** Read-only Marqdo dependency identity of the current workspace. */
  async projectDependencies(): Promise<ProjectDependencyStatus> {
    return await readProjectDependencies(this.workspace)
  }

  /** Installed View Tool identity used by the reader bridge. */
  async #viewTool(): Promise<ReaderViewTool | undefined> {
    const status = await this.ecosystem.status()
    const tool = status.tools.find(candidate => candidate.command === 'view')
    if (tool === undefined) return undefined
    const record = await readJson<Record<string, unknown>>(join(tool.path, 'record.json'))
    if (record === undefined || typeof record.entrypoint !== 'string' || record.entrypoint === '') return undefined
    const binaryPath = join(tool.path, record.entrypoint)
    if (!isWithin(tool.path, binaryPath)) return undefined
    const info = await stat(binaryPath).catch(() => undefined)
    if (info === undefined || !info.isFile()) return undefined
    const digest = await digestFile(binaryPath)
    const sourceSha = (await readText(join(tool.path, 'SOURCE_SHA')))?.trim() || null
    return {
      command: 'view',
      version: typeof record.version === 'string' ? record.version : tool.version,
      path: tool.path,
      entrypoint: record.entrypoint,
      binaryPath,
      binarySha256: digest.slice('sha256:'.length),
      sourceSha,
    }
  }

  /** Reader availability and installed View/CLI identity. */
  async readerStatus(): Promise<ReaderStatus> {
    return await this.reader.status()
  }

  /** Open one read-only View package for a workspace or knowledge source. */
  async openReader(request: Parameters<ReaderService['open']>[0]): Promise<ReaderPackage> {
    return await this.reader.open(request)
  }

  /** Read source text for the reader's source toggle. */
  async readerSource(request: Parameters<ReaderService['source']>[0]): Promise<ReaderSourceText> {
    return await this.reader.source(request)
  }

  /** Installed capabilities visible to one agent/session scope. */
  async visibleCapabilities(sessionId: string | null): Promise<VisibleCapability[]> {
    return await this.capabilities.visible(sessionId, this.workspace)
  }

  /** Installed capability projection for the workbench. */
  async capabilityViews(): Promise<CapabilityView[]> {
    return await this.capabilities.capabilities()
  }

  /** Stable identity used by local diagnostic reports. */
  async identity(): Promise<DiagnosticIdentity> {
    const status = await this.ecosystem.status()
    const environment = status.current
    return {
      app: {
        name: 'marqdo-harness',
        version: APP_VERSION,
        source_sha: process.env.MQDH_SOURCE_SHA?.trim() || null,
      },
      platform: { target: targetTriple(), os: process.platform, node: process.version },
      runtime: {
        installed: status.runtime.installed,
        version: status.runtime.version,
        source_sha: environment?.source_sha ?? null,
        bundle_digest: status.std.digest,
        protocols: environment?.protocols ?? {},
      },
      tools: status.tools.map(tool => ({ command: tool.command, version: tool.version })),
      environment_id: environment?.id ?? null,
    }
  }

  /** Aggregate real state for the workbench and `marqdo_ecosystem(status)`. */
  async status(): Promise<MdhStatus> {
    const collections = await this.knowledge.collections()
    const market = await this.market.current()
    const capabilities = await this.capabilities.capabilities()
    return {
      home: this.layout.home,
      workspace: this.workspace,
      ecosystem: await this.ecosystem.status(),
      market: {
        entries: market.entries.length,
        installed: capabilities.length,
        enabled: capabilities.filter(capability => capability.enabled.length > 0).length,
      },
      knowledge: {
        collections: collections.length,
        sources: collections.reduce((sum, collection) => sum + collection.sources.length, 0),
        enabled: collections.filter(collection => collection.enabled).length,
      },
      privacy: { telemetry: false, sessionUpload: false, pluginInstall: false },
      platform: `${process.platform}-${process.arch}`,
      node: process.version,
      update: await this.updater.state(),
    }
  }

  /** Static check with a source-digest cache scoped to the resolved CLI binary. */
  async check(relativePath: string, options: { readonly sessionId?: string | null | undefined } = {}): Promise<CheckedDocument> {
    const absolute = await resolveDocument(this.workspace, relativePath)
    const digest = await digestFile(absolute)
    const cli = await this.cli(options.sessionId)
    if (!cli) throw new Error('no Marqdo CLI is installed; install a trusted runtime from the Ecosystem page')
    const cacheKey = `${cli.bin}:${relativePath}`
    const cached = this.#analysisCache.get(cacheKey)
    if (cached && cached.sourceDigest === digest) return cached
    const checked = await cli.check(relativePath)
    this.#analysisCache.set(cacheKey, checked)
    return checked
  }

  /**
   * Find installed/available capabilities relevant to a query.
   * @param query - free text matched against names, signatures and titles.
   * @param options - kind filter, result bound and optional workspace subtree.
   */
  async find(
    query: string,
    options: {
      kind?: string | undefined
      limit?: number | undefined
      path?: string | undefined
      sessionId?: string | null | undefined
    } = {},
  ): Promise<FunctionCandidate[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 8, 20))
    const needle = query.trim().toLocaleLowerCase()
    const candidates: FunctionCandidate[] = []
    const [status, visible, installed] = await Promise.all([
      this.ecosystem.status(),
      this.visibleCapabilities(options.sessionId ?? null),
      this.capabilityViews(),
    ])
    const enabledCommands = new Set(visible.flatMap(capability => capability.kind === 'tool' && capability.command !== null ? [capability.command] : []))
    const managedCommands = new Set(installed.flatMap(capability => capability.kind === 'tool' && capability.command !== null ? [capability.command] : []))
    if (!options.kind || options.kind === 'tool') {
      for (const tool of status.tools) {
        if (managedCommands.has(tool.command) && !enabledCommands.has(tool.command)) continue
        if (!needle || tool.command.toLocaleLowerCase().includes(needle) || needle.includes(tool.command.toLocaleLowerCase())) {
          candidates.push({
            id: `tool:${tool.command}`, kind: 'tool', title: `marqdo ${tool.command}`,
            signature: null, location: tool.path, summary: 'installed CLI Tool command',
            availability: 'available', source: 'ecosystem',
          })
        }
      }
    }
    if (!options.kind || options.kind === 'ext') {
      for (const capability of visible) {
        if (capability.kind !== 'ext') continue
        const haystack = `${capability.name} ${capability.id} ${capability.path}`.toLocaleLowerCase()
        if (!needle || haystack.includes(needle)) {
          candidates.push({
            id: `ext:${capability.key}`,
            kind: 'ext',
            title: capability.name,
            signature: null,
            location: capability.path,
            summary: `user-enabled installed extension ${capability.version}; permissions: ${capability.permissions.join(', ') || 'none declared'}`,
            availability: 'available',
            source: 'ecosystem',
          })
        }
        if (candidates.length >= limit) return candidates.slice(0, limit)
      }
    }
    if (!options.kind || options.kind === 'stdlib') {
      for (const module of status.std.modules) {
        const title = module.replace(/\.mq\.md$/, '')
        if (!needle || title.toLocaleLowerCase().includes(needle)) {
          candidates.push({
            id: `stdlib:${module}`, kind: 'stdlib', title,
            signature: null, location: `stdlib/${module}`, summary: 'module in the active stdlib Bundle',
            availability: status.std.installed ? 'available' : 'unavailable', source: 'ecosystem',
          })
        }
      }
    }
    if (candidates.length >= limit) return candidates.slice(0, limit)
    const documents = await listDocuments(this.workspace, { maxFiles: 40 })
    const filtered = options.path
      ? documents.filter(document => document.relative.startsWith(options.path ?? ''))
      : documents
    let analyzed = 0
    for (const document of filtered) {
      if (analyzed >= 12) break
      let checked: CheckedDocument
      try {
        checked = await this.check(document.relative)
      } catch {
        continue
      }
      analyzed++
      const sourceText = await readFile(join(this.workspace, document.relative), 'utf8').catch(() => '')
      for (const fn of checked.analysis.functions) {
        const signature = formatSignature(fn)
        const qName = qualifiedFunctionName(fn)
        const docSummary = extractSectionSummary(sourceText, fn.span?.start ?? null, fn.span?.end ?? null)
        const haystack = `${fn.localName} ${fn.namespace ?? ''} ${signature} ${docSummary}`.toLocaleLowerCase()
        if (!needle || haystack.includes(needle)) {
          const span = fn.span
          candidates.push({
            id: `workspace:${document.relative}#${span?.start ?? 0}-${span?.end ?? 0}@${checked.sourceDigest}`,
            kind: 'function',
            title: qName,
            signature,
            location: `${document.relative}:${span?.start ?? 0}-${span?.end ?? 0}`,
            summary: `${docSummary ? `${docSummary} — ` : ''}Marqdo function in ${document.relative}; effects: ${fn.effects.join(', ') || 'none declared'}`,
            availability: 'available',
            source: 'analysis',
            target: `${document.relative}#${qName}`,
            effects: fn.effects,
            param_schema: functionParamsJsonSchema(fn),
            defaults: functionDefaultsMap(fn),
            ...(docSummary ? { doc_summary: docSummary } : {}),
          })
        }
        if (candidates.length >= limit) return candidates.slice(0, limit)
      }
    }
    return candidates.slice(0, limit)
  }

  /**
   * Read one exact candidate with a bounded range.
   * @param id - `workspace:<rel>#<start>-<end>[@digest]`, `knowledge:<collection>:<rel>` or `ext:<capability key>`.
   */
  async read(
    id: string,
    options: { start?: number | undefined; end?: number | undefined; maxBytes?: number | undefined } = {},
  ): Promise<ReadResult> {
    if (id.startsWith('knowledge:')) {
      const [, collection, ...rest] = id.split(':')
      if (collection === undefined) throw new Error(`invalid knowledge candidate: ${id}`)
      const relPath = rest.join(':').split('#')[0] ?? ''
      if (relPath === '') throw new Error(`invalid knowledge candidate: ${id}`)
      const result = await this.knowledge.read({
        collection, relPath, start: options.start, end: options.end, maxBytes: options.maxBytes,
      })
      return {
        id, kind: 'knowledge', source_ref: `knowledge:${collection}:${relPath}`,
        digest: result.digest, start: result.start, end: result.end, text: result.text,
        truncated: result.end - result.start >= (options.maxBytes ?? 16 * 1024),
      }
    }
    if (id.startsWith('ext:')) {
      const key = id.slice('ext:'.length)
      const described = await this.capabilities.describe(key)
      return {
        id, kind: 'ext', source_ref: `ext:${key}`,
        digest: described.digest, start: 0, end: described.text.length,
        text: described.text, truncated: described.text.endsWith('…'),
      }
    }
    // Support URL-encoded `marqdo-knowledge` unit ids (`["unit","<relPath>",...]`) safely within workspace.
    if (id.startsWith('%5B') || id.startsWith('[')) {
      let decoded = id
      try {
        decoded = decodeURIComponent(id)
      } catch {
        throw new Error(`unsupported candidate id: ${id}`)
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(decoded)
      } catch {
        throw new Error(`unsupported candidate id: ${id}`)
      }
      if (Array.isArray(parsed) && parsed[0] === 'unit' && typeof parsed[1] === 'string' && parsed[1] !== '') {
        const rel = parsed[1]
        const absolute = await resolveDocument(this.workspace, rel)
        const digest = await digestFile(absolute)
        const bytes = await readFile(absolute)
        const maxBytes = Math.max(1, Math.min(options.maxBytes ?? 12 * 1024, 128 * 1024))
        const start = Math.max(0, Math.min(options.start ?? 0, bytes.byteLength))
        const end = Math.max(start, Math.min(options.end ?? start + maxBytes, bytes.byteLength, start + maxBytes))
        return {
          id, kind: 'workspace', source_ref: `workspace:${rel}`, digest,
          start, end, text: bytes.subarray(start, end).toString('utf8'),
          truncated: end < bytes.byteLength,
        }
      }
      throw new Error(`unsupported candidate id: ${id}`)
    }
    if (!id.startsWith('workspace:')) throw new Error(`unsupported candidate id: ${id}`)
    const body = id.slice('workspace:'.length)
    const [location, digestPart] = body.split('@')
    if (location === undefined) throw new Error(`invalid candidate id: ${id}`)
    const [relativePath, range] = location.split('#')
    if (relativePath === undefined) throw new Error(`invalid candidate id: ${id}`)
    const rangeParts = (range ?? '').split('-').map(value => Number.parseInt(value, 10))
    const rangeStart = rangeParts[0]
    const rangeEnd = rangeParts[1]
    const absolute = await resolveDocument(this.workspace, relativePath)
    const digest = await digestFile(absolute)
    if (digestPart && digestPart !== digest) throw new Error('candidate digest no longer matches the workspace source')
    const bytes = await readFile(absolute)
    const maxBytes = Math.max(1, Math.min(options.maxBytes ?? 12 * 1024, 128 * 1024))
    const fallbackStart = Number.isFinite(rangeStart) && rangeStart !== undefined ? rangeStart : 0
    const start = Math.max(0, Math.min(options.start ?? fallbackStart, bytes.byteLength))
    const fallbackEnd = Number.isFinite(rangeEnd) && rangeEnd !== undefined && rangeEnd > start ? rangeEnd : start + maxBytes
    const requestedEnd = options.end ?? fallbackEnd
    const end = Math.max(start, Math.min(requestedEnd, bytes.byteLength, start + maxBytes))
    return {
      id, kind: 'workspace', source_ref: `workspace:${relativePath}`, digest,
      start, end, text: bytes.subarray(start, end).toString('utf8'),
      truncated: end < bytes.byteLength,
    }
  }

  /**
   * Execute one checked document through the CLI and persist evidence.
   * When `sessionId` is supplied, the session is pinned to its active
   * environment before execution so later `current` switches do not affect it.
   * The caller has already obtained approval.
   */
  async execute(input: {
    relativePath: string
    action: 'run' | 'call'
    functionName?: string | undefined
    args?: readonly string[] | undefined
    mode: SandboxMode
    grants: Grants
    checked: CheckedDocument
    sessionId?: string | null | undefined
    maxRunMs?: number | undefined
  }): Promise<{ executed: ExecutedDocument; evidence: RunEvidence; record: RunRecord }> {
    const sessionId = input.sessionId?.trim() || null
    if (sessionId !== null) {
      const existingPin = await this.ecosystem.sessionPin(sessionId)
      if (existingPin === undefined && (await this.ecosystem.current()) !== undefined) {
        await this.ecosystem.pinSession(sessionId)
      }
    }
    const environment = await this.ecosystem.resolveForSession(sessionId)
    const cli = await this.cli(sessionId)
    if (!cli) throw new Error('no Marqdo CLI is installed')
    const executed = await cli.execute({
      relativePath: input.relativePath,
      action: input.action,
      functionName: input.functionName,
      args: input.args,
      mode: input.mode,
      grants: input.grants,
      expectedAnalysisDigest: input.checked.analysis.digest,
      limits: { timeoutMs: input.maxRunMs ?? this.config.maxRunMs ?? 300_000 },
    })
    let lockDigest: string | null = null
    try {
      lockDigest = await digestFile(join(this.workspace, 'marqdo.lock'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const record: RunEvidence = {
      schema: 'marqdo.mqdh.run-evidence',
      schema_version: 1,
      run_id: this.evidence.keyFor(executed.observation.runId ?? `run-${Date.now()}`),
      created_at: new Date().toISOString(),
      workspace: this.workspace,
      document: input.relativePath,
      document_digest: input.checked.sourceDigest,
      analysis_digest: input.checked.analysis.digest,
      environment_id: environment?.id ?? null,
      cli: {
        path: cli.bin,
        version: cli.version ?? null,
        source_sha: cli.sourceSha ?? null,
      },
      bundle_digest: environment?.bundle.tree_digest ?? null,
      lock_digest: lockDigest,
      action: input.action,
      function_name: input.functionName ?? null,
      arguments: [...(input.args ?? [])],
      mode: input.mode,
      grants: input.grants,
      status: executed.observation.status,
      terminal_kind: executed.observation.terminalKind ?? null,
      result: {
        value: executed.observation.value ?? null,
        error: executed.observation.error ?? null,
        value_render: renderResult(executed.observation.value),
      },
      observation: {
        event_count: executed.observation.eventCount,
        violations: executed.observation.violations,
        stored: true,
      },
      result_artifact: null,
    }
    await this.evidence.save(record, executed.observationText)
    const stored = await this.evidence.read(record.run_id, this.workspace)
    if (!stored) throw new Error('evidence record was not readable after save')
    return { executed, evidence: record, record: stored }
  }

  /**
   * Bind one approved local workflow step to its checked document, function,
   * rule version, mode/grants, budget and pinned session environment.
   */
  async createScopedStep(input: {
    readonly sessionId: string
    readonly ruleVersion: string
    readonly relativePath: string
    readonly action: 'run' | 'call'
    readonly functionName?: string | undefined
    readonly mode: SandboxMode
    readonly grants: Grants
    readonly maxRuns?: number | undefined
    readonly maxRunMs?: number | undefined
  }): Promise<ScopedStepRecord> {
    // Validate mode/grants strictly before persisting a scope.
    grantArguments(input.mode, input.grants)
    const existingPin = await this.ecosystem.sessionPin(input.sessionId)
    if (existingPin === undefined && (await this.ecosystem.current()) !== undefined) {
      await this.ecosystem.pinSession(input.sessionId)
    }
    const environment = await this.ecosystem.resolveForSession(input.sessionId)
    const checked = await this.check(input.relativePath, { sessionId: input.sessionId })
    return await this.scopes.create({
      sessionId: input.sessionId,
      ruleVersion: input.ruleVersion,
      workspace: this.workspace,
      checked,
      action: input.action,
      functionName: input.functionName,
      mode: input.mode,
      grants: input.grants,
      environmentId: environment?.id ?? null,
      maxRuns: input.maxRuns,
      maxRunMs: input.maxRunMs ?? this.config.maxRunMs,
    })
  }

  /**
   * Execute inside an already-bound scoped step, enforcing target identity,
   * grant bounds, source/lock freshness, session environment pin and budget.
   */
  async executeScopedStep(input: {
    readonly stepId: string
    readonly args?: readonly string[] | undefined
    readonly document?: string | undefined
    readonly action?: 'run' | 'call' | undefined
    readonly functionName?: string | undefined
    readonly mode?: SandboxMode | undefined
    readonly grants?: Grants | undefined
  }): Promise<{
    step: ScopedStepRecord
    executed: ExecutedDocument
    evidence: RunEvidence
    record: RunRecord
  }> {
    const step = await this.scopes.read(input.stepId)
    if (step === null) throw new ScopeError('scope.not_found', `unknown scoped step: ${input.stepId}`)
    await this.scopes.assertExecutionAllowed(step, {
      document: input.document,
      action: input.action,
      functionName: input.functionName,
      mode: input.mode,
      grants: input.grants,
    })
    const checked = await this.check(step.document, { sessionId: step.session_id })
    if (checked.analysis.digest !== step.analysis_digest) {
      throw new ScopeError('scope.stale_analysis', 'analysis digest changed since scope binding; re-check and re-approve')
    }
    const result = await this.execute({
      relativePath: step.document,
      action: step.action,
      functionName: step.function_name ?? undefined,
      args: input.args,
      mode: input.mode ?? step.mode,
      grants: input.grants ?? step.grants,
      checked,
      sessionId: step.session_id,
      maxRunMs: step.budget.max_run_ms,
    })
    const updated = await this.scopes.recordRun(step.step_id, {
      run_id: result.evidence.run_id,
      executed_at: result.evidence.created_at,
      status: result.evidence.status,
      arguments: [...(input.args ?? [])],
      environment_id: result.evidence.environment_id,
      value_render: result.evidence.result.value_render,
    })
    return { step: updated, ...result }
  }

  /** Search enabled private knowledge collections. */
  async searchKnowledge(
    query: string,
    options: { collections?: readonly string[] | undefined; limit?: number | undefined } = {},
  ): Promise<KnowledgeSearchResult> {
    return await this.knowledge.search({ query, collections: options.collections, limit: options.limit })
  }
}

/** Render a completed ValueWire value without converting integers to JS numbers. */
function renderResult(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.type === 'string' && typeof record.decimal === 'string') return record.decimal
  if (record.type === 'float' && typeof record.value === 'number' && Number.isFinite(record.value)) {
    return String(record.value)
  }
  return JSON.stringify(value)
}

/** Format one function for model-facing summaries. */
export function describeFunction(fn: AnalysisFunction): string {
  return `${formatSignature(fn)} — ${fn.moduleId}`
}
