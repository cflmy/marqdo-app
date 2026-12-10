/**
 * User-level capability store.
 *
 * Installing a market entry writes a verified payload below
 * `MQDH_HOME/capabilities/store`; it never edits the project manifest or lock.
 * A capability is visible to a model only after the user enables it for a
 * global, session or project scope, and it is callable only while an active
 * version exists. Project import and lock generation run the published CLI
 * commands; the application never writes `marqdo.lock`.
 *
 * @module @marqdo/mqdh-harness/market/capabilities
 */

import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access, copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat,
} from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { copyTree, digestBytes, digestFile, isDirectory, isWithin, readJson, readText, writeJsonAtomic } from '../core/fsx.ts'
import type { MdhLayout } from '../core/home.ts'
import { withLock } from '../core/lock.ts'
import { runProcess, type RunResult } from '../core/process.ts'
import { extractArchive } from '../core/tar.ts'
import type { EgressClient } from '../network/client.ts'
import type { MarqdoCli } from '../execution/cli.ts'
import {
  compareVersions, emptyCapabilityIndex, entryKey, parseCapabilityIndex, safeSegment,
  scopeMatches, verifyMarketSignature,
} from './contract.ts'
import type {
  CapabilityAudit, CapabilityImport, CapabilityIndex, CapabilityRecord, CapabilityScope,
  CapabilityVersion, MarketEntry, MarketIndex, MarketManifest,
} from './contract.ts'
import type { MarketIndexService } from './index.ts'
import { MARKET_ERROR, MarketError } from './errors.ts'

/** Scope supplied by the Web UI. */
export interface ScopeRequest {
  readonly kind: 'global' | 'session' | 'project'
  readonly id?: string | undefined
}

/** One installed capability rendered for the workbench. */
export interface CapabilityView {
  readonly key: string
  readonly kind: 'ext' | 'tool'
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly source_id: string
  readonly source_label: string
  readonly source_kind: 'gitea' | 'github' | 'gitee' | 'directory'
  readonly active_version: string | null
  readonly active_sha256: string | null
  readonly active_path: string | null
  readonly command: string | null
  readonly versions: readonly {
    readonly version: string
    readonly sha256: string
    readonly size: number
    readonly installed_at: string
    readonly active: boolean
    readonly build_executed: boolean
    readonly tool_registered: boolean
  }[]
  readonly enabled: readonly CapabilityScope[]
  readonly imports: readonly CapabilityImport[]
  readonly project_references: readonly string[]
  readonly update_available: boolean
  readonly latest_version: string | null
  readonly build_required: boolean
  readonly ready: boolean
}

/** One capability visible to a model scope. */
export interface VisibleCapability {
  readonly key: string
  readonly kind: 'ext' | 'tool'
  readonly id: string
  readonly name: string
  readonly version: string
  readonly path: string
  readonly command: string | null
  readonly permissions: readonly string[]
  readonly effects: readonly string[]
  readonly enabled_by: readonly string[]
}

/** Install outcome. */
export interface InstallOutcome {
  readonly capability: CapabilityView
  readonly version: CapabilityVersion
  readonly already_installed: boolean
  readonly activated: boolean
  readonly pending_activation: boolean
  readonly requires_build: boolean
}

/** Project import outcome. */
export interface ImportOutcome {
  readonly alias: string
  /** Project-relative dependency path written to `marqdo.yaml` by the CLI. */
  readonly path: string
  /** Canonical installed payload path. */
  readonly store_path: string
  readonly manifest: string | null
  readonly next: string
}

/** Dependency on the CLI binary, kept as a narrow callback. */
type CliProvider = () => Promise<MarqdoCli | undefined>

/** Dependency on the active environment's isolated Tool home. */
type ToolHomeProvider = () => Promise<string | undefined>

/** Capability store options. */
export interface CapabilityStoreOptions {
  readonly layout: MdhLayout
  readonly network: EgressClient
  readonly market: MarketIndexService
  readonly cli: CliProvider
  readonly toolHome: ToolHomeProvider
  readonly workspace: () => string
}

/** Find one regular file below a root without following links. */
async function findNamedFile(root: string, name: string, maxDepth: number): Promise<string | undefined> {
  const queue: { directory: string; depth: number }[] = [{ directory: root, depth: 0 }]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined) break
    const entries = await readdir(current.directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))
    for (const entry of entries) {
      const absolute = join(current.directory, entry.name)
      if (entry.isFile() && entry.name === name) return absolute
      if (entry.isDirectory() && current.depth < maxDepth) {
        queue.push({ directory: absolute, depth: current.depth + 1 })
      }
    }
  }
  return undefined
}

/** Move the directory produced by the archive to the payload root. */
async function locateRoot(tree: string): Promise<string> {
  const entries = await readdir(tree, { withFileTypes: true })
  const files = await readdir(tree)
  const only = entries[0]
  if (files.length === 1 && only !== undefined && only.isDirectory()) return join(tree, only.name)
  return tree
}

/** Resolve a build program from an absolute path or PATH. */
async function resolveProgram(name: string): Promise<string> {
  if (isAbsolute(name)) return name
  const path = process.env.PATH
  if (path === undefined) throw new MarketError(MARKET_ERROR.buildFailed, `cannot resolve build program: ${name}`)
  for (const directory of path.split(delimiter)) {
    if (directory === '') continue
    const candidate = join(directory, name)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  throw new MarketError(MARKET_ERROR.buildFailed, `build program is not executable: ${name}`)
}

/** Compare an installed version against a newer market version. */
function isNewer(installed: string | null, latest: string | null): boolean {
  if (installed === null || latest === null) return false
  return compareVersions(installed, latest) > 0
}

/** Active version of one record. */
function activeOf(record: CapabilityRecord): CapabilityVersion | null {
  if (record.active === null) return null
  return record.versions.find(version => version.sha256 === record.active) ?? null
}

/** Absolute payload path of one version. */
function payloadPath(layout: MdhLayout, version: CapabilityVersion): string {
  return join(layout.capabilityStore, version.path)
}

/** Command declared by one capability manifest. */
function commandOf(version: CapabilityVersion): string | null {
  const command = version.manifest.tools[0]
  return command === undefined ? null : command
}

/** Whether a version satisfies its declared build requirement. */
function buildSatisfied(version: CapabilityVersion): boolean {
  if (version.manifest.build?.required !== true) return true
  return version.build_executed
}

/** The installed-capability authority. */
export class CapabilityStore {
  readonly #layout: MdhLayout
  readonly #network: EgressClient
  readonly #market: MarketIndexService
  readonly #cli: CliProvider
  readonly #toolHome: ToolHomeProvider
  readonly #workspace: () => string

  constructor(options: CapabilityStoreOptions) {
    this.#layout = options.layout
    this.#network = options.network
    this.#market = options.market
    this.#cli = options.cli
    this.#toolHome = options.toolHome
    this.#workspace = options.workspace
  }

  /** Project scope identity derived from the resolved workspace path. */
  projectDigest(): string {
    return digestBytes(resolve(this.#workspace()))
  }

  /** Read the authoritative capability index. */
  async index(): Promise<CapabilityIndex> {
    const raw = await readJson<Record<string, unknown>>(this.#layout.capabilityIndex)
    return raw === undefined ? emptyCapabilityIndex() : parseCapabilityIndex(raw)
  }

  /** Write the capability index atomically. */
  async #write(index: CapabilityIndex): Promise<void> {
    await writeJsonAtomic(this.#layout.capabilityIndex, index, 0o600)
  }

  /** Append one audit record. */
  async #audit(record: CapabilityAudit): Promise<void> {
    const handle = await open(this.#layout.capabilityAudit, 'a', 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(record)}\n`)
    } finally {
      await handle.close()
    }
  }

  /** Read recent audit records, newest last. */
  async audit(limit = 100): Promise<CapabilityAudit[]> {
    let text = ''
    try {
      text = await readFile(this.#layout.capabilityAudit, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return []
    }
    const records: CapabilityAudit[] = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      try {
        const parsed: unknown = JSON.parse(line)
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          const value = parsed as Record<string, unknown>
          const action = value.action
          const actions = ['install', 'activate', 'enable', 'disable', 'uninstall', 'project-import', 'project-lock', 'build']
          if (typeof value.at !== 'string' || typeof action !== 'string' || !actions.includes(action)) continue
          if (typeof value.key !== 'string' || typeof value.source_id !== 'string') continue
          if (value.result !== 'ok' && value.result !== 'failed') continue
          records.push({
            at: value.at,
            action: action as CapabilityAudit['action'],
            key: value.key,
            source_id: value.source_id,
            version: typeof value.version === 'string' ? value.version : null,
            sha256: typeof value.sha256 === 'string' ? value.sha256 : null,
            scope: typeof value.scope === 'string' ? value.scope : null,
            result: value.result,
            detail: typeof value.detail === 'string' ? value.detail : null,
          })
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    return records.slice(-Math.max(1, limit))
  }

  /** Read project manifest/lock text for conservative reference checks. */
  async #projectTexts(): Promise<{ manifest: string; lock: string }> {
    const workspace = this.#workspace()
    return {
      manifest: (await readText(join(workspace, 'marqdo.yaml'))) ?? '',
      lock: (await readText(join(workspace, 'marqdo.lock'))) ?? '',
    }
  }

  /** Conservative literal references; this is not a second lock parser. */
  #references(record: CapabilityRecord, texts: { manifest: string; lock: string }): string[] {
    const active = activeOf(record)
    if (active === null) return []
    const needles = [
      payloadPath(this.#layout, active),
      ...record.imports.flatMap(item => [item.path, ...(item.project_path === null ? [] : [item.project_path])]),
    ]
    const found: string[] = []
    for (const needle of needles) {
      if (texts.manifest.includes(needle)) found.push('marqdo.yaml')
      if (texts.lock.includes(needle)) found.push('marqdo.lock')
    }
    return [...new Set(found)]
  }

  /** Render one capability record. */
  #view(record: CapabilityRecord, market: MarketIndex, texts: { manifest: string; lock: string }): CapabilityView {
    const active = activeOf(record)
    const entry = market.entries.find(candidate => candidate.key === record.key)
    const latest = entry?.version ?? null
    const version = active ?? record.versions[0] ?? null
    const buildRequired = version?.manifest.build?.required === true
    const ready = active !== null && buildSatisfied(active) && (record.kind !== 'tool' || active.tool_registered)
    return {
      key: record.key,
      kind: record.kind,
      id: record.id,
      name: record.name,
      summary: record.summary,
      source_id: record.source_id,
      source_label: record.source_label,
      source_kind: record.source_kind,
      active_version: active?.version ?? null,
      active_sha256: active?.sha256 ?? null,
      active_path: active === null ? null : payloadPath(this.#layout, active),
      command: active === null ? null : commandOf(active),
      versions: record.versions.map(item => ({
        version: item.version,
        sha256: item.sha256,
        size: item.size,
        installed_at: item.installed_at,
        active: active?.sha256 === item.sha256,
        build_executed: item.build_executed,
        tool_registered: item.tool_registered,
      })),
      enabled: record.enabled,
      imports: record.imports,
      project_references: this.#references(record, texts),
      update_available: isNewer(active?.version ?? null, latest),
      latest_version: latest,
      build_required: buildRequired,
      ready,
    }
  }

  /** List installed capabilities. */
  async capabilities(): Promise<CapabilityView[]> {
    const index = await this.index()
    const market = await this.#market.current()
    const texts = await this.#projectTexts()
    return index.capabilities
      .map(record => this.#view(record, market, texts))
      .sort((left, right) => left.name.localeCompare(right.name, 'en'))
  }

  /** Read one capability by key. */
  async capability(key: string): Promise<CapabilityView | undefined> {
    return (await this.capabilities()).find(capability => capability.key === key)
  }

  /**
   * Read the bounded manifest text of one installed capability.
   * @param key - capability key.
   * @param maxBytes - maximum returned bytes.
   */
  async describe(key: string, maxBytes = 16 * 1024): Promise<{ text: string; path: string; digest: string }> {
    const index = await this.index()
    const record = index.capabilities.find(item => item.key === key)
    if (record === undefined) throw new MarketError(MARKET_ERROR.capabilityNotInstalled, `capability is not installed: ${key}`)
    const active = activeOf(record)
    if (active === null) throw new MarketError(MARKET_ERROR.capabilityVersionUnknown, `capability has no active version: ${key}`)
    const text = JSON.stringify({
      key: record.key,
      name: record.name,
      kind: record.kind,
      source: { id: record.source_id, label: record.source_label },
      version: active.version,
      path: payloadPath(this.#layout, active),
      manifest: active.manifest,
      signature: active.signature,
    }, null, 2)
    return {
      text: text.length > maxBytes ? `${text.slice(0, maxBytes)}…` : text,
      path: payloadPath(this.#layout, active),
      digest: `sha256:${active.sha256}`,
    }
  }

  /** Read installed capabilities visible in one model scope. */
  async visible(sessionId: string | null, workspace = this.#workspace()): Promise<VisibleCapability[]> {
    const index = await this.index()
    const project = digestBytes(resolve(workspace))
    const visible: VisibleCapability[] = []
    for (const record of index.capabilities) {
      const active = activeOf(record)
      if (active === null) continue
      if (!buildSatisfied(active)) continue
      if (record.kind === 'tool' && !active.tool_registered) continue
      const matching = record.enabled.filter(scope => scopeMatches(scope, sessionId, project))
      if (matching.length === 0) continue
      visible.push({
        key: record.key,
        kind: record.kind,
        id: record.id,
        name: record.name,
        version: active.version,
        path: payloadPath(this.#layout, active),
        command: commandOf(active),
        permissions: active.manifest.permissions,
        effects: active.manifest.effects,
        enabled_by: matching.map(scope => scope.id === null ? scope.kind : `${scope.kind}:${scope.id}`),
      })
    }
    return visible.sort((left, right) => left.name.localeCompare(right.name, 'en'))
  }

  /** Resolve the local source root for a directory entry. */
  async #copyLocalAsset(entry: MarketEntry, destination: string): Promise<{ size: number; sha256: string }> {
    if (entry.asset.relative === null) throw new MarketError(MARKET_ERROR.installFailed, 'market entry has no local asset')
    const config = await this.#market.config()
    const source = config.sources.find(item => item.id === entry.source_id)
    if (source === undefined || source.kind !== 'directory' || source.path === null) {
      throw new MarketError(MARKET_ERROR.installFailed, `directory source ${entry.source_id} is not configured`)
    }
    const root = await realpath(source.path)
    const absolute = resolve(join(root, entry.asset.relative))
    if (!isWithin(root, absolute) || isAbsolute(entry.asset.relative)) {
      throw new MarketError(MARKET_ERROR.archiveUnsafe, `market asset escapes its source: ${entry.asset.relative}`)
    }
    const info = await lstat(absolute).catch(() => undefined)
    if (info === undefined || info.isSymbolicLink() || !info.isFile()) {
      throw new MarketError(MARKET_ERROR.archiveUnsafe, `market asset is not a regular file: ${entry.asset.name}`)
    }
    const canonical = await realpath(absolute)
    if (!isWithin(root, canonical)) throw new MarketError(MARKET_ERROR.archiveUnsafe, 'market asset resolves outside its source')
    await copyFile(absolute, destination, constants.COPYFILE_EXCL)
    const digest = await digestFile(destination)
    if (digest !== `sha256:${entry.asset.sha256}`) {
      throw new MarketError(MARKET_ERROR.digestMismatch, `market asset digest mismatch: ${entry.asset.name}`)
    }
    const size = (await stat(destination)).size
    if (entry.asset.size !== null && entry.asset.size !== size) {
      throw new MarketError(MARKET_ERROR.digestMismatch, `market asset size mismatch: ${entry.asset.name}`)
    }
    return { size, sha256: entry.asset.sha256 }
  }

  /** Download a remote asset through the single egress client. */
  async #downloadAsset(entry: MarketEntry, destination: string): Promise<{ size: number; sha256: string }> {
    if (entry.asset.url === null) throw new MarketError(MARKET_ERROR.installFailed, 'market entry has no remote asset')
    const config = await this.#market.config()
    const source = config.sources.find(item => item.id === entry.source_id)
    if (source === undefined || source.base === null || !entry.asset.url.startsWith(`${source.base}/`)) {
      throw new MarketError(MARKET_ERROR.installFailed, 'market asset URL is outside its configured source')
    }
    const result = await this.#network.download({
      purpose: 'market',
      url: entry.asset.url,
      destination,
      sha256: entry.asset.sha256,
      ...(entry.asset.size === null ? {} : { size: entry.asset.size }),
    })
    return { size: result.size, sha256: result.sha256.replace(/^sha256:/, '') }
  }

  /** Explicitly run a declared build command. */
  async #build(version: CapabilityVersion, root: string): Promise<void> {
    const build = version.manifest.build
    if (build === null || !build.required) return
    if (build.command.length === 0) {
      throw new MarketError(MARKET_ERROR.buildFailed, 'build is required but no command is declared')
    }
    const program = await resolveProgram(build.command[0] ?? '')
    let result: RunResult
    try {
      result = await runProcess(program, build.command.slice(1), {
        cwd: root,
        env: { HOME: process.env.HOME, PATH: process.env.PATH },
        limits: { timeoutMs: 10 * 60_000, maxOutputBytes: 1024 * 1024 },
      })
    } catch (error) {
      throw new MarketError(MARKET_ERROR.buildFailed, error instanceof Error ? error.message : String(error))
    }
    if (result.exitCode !== 0) {
      throw new MarketError(MARKET_ERROR.buildFailed, `build failed: ${(result.stderr || result.stdout).slice(0, 600)}`)
    }
  }

  /** Register an extracted Tool payload with the active CLI Tool home. */
  async #registerTool(version: CapabilityVersion, root: string): Promise<string> {
    const manifestPath = await findNamedFile(root, 'tool.json', 3)
    if (manifestPath === undefined) throw new MarketError(MARKET_ERROR.installFailed, 'tool payload has no tool.json')
    const tool = await readJson<{ command?: unknown }>(manifestPath)
    if (typeof tool?.command !== 'string') throw new MarketError(MARKET_ERROR.installFailed, 'tool.json has no command')
    const expected = commandOf(version)
    if (expected !== null && tool.command !== expected) {
      throw new MarketError(MARKET_ERROR.installFailed, `tool.json command ${tool.command} does not match ${expected}`)
    }
    const cli = await this.#cli()
    const toolHome = await this.#toolHome()
    if (!cli || !toolHome) throw new MarketError(MARKET_ERROR.runtimeNotInstalled, 'install a Runtime before registering a Tool')
    const installed = await runProcess(cli.bin, ['tool', 'install', manifestPath], {
      cwd: dirname(manifestPath),
      env: { MARQDO_TOOL_HOME: toolHome },
      limits: { timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 },
    })
    if (installed.exitCode !== 0) {
      throw new MarketError(MARKET_ERROR.installFailed, `tool install failed: ${(installed.stderr || installed.stdout).slice(0, 600)}`)
    }
    return tool.command
  }

  /** Remove one CLI Tool command when the runtime is available. */
  async #unregisterTool(command: string): Promise<void> {
    const cli = await this.#cli()
    const toolHome = await this.#toolHome()
    if (!cli || !toolHome) throw new MarketError(MARKET_ERROR.runtimeNotInstalled, 'the active Runtime is required to remove a Tool')
    const removed = await runProcess(cli.bin, ['tool', 'remove', command], {
      cwd: dirname(cli.bin),
      env: { MARQDO_TOOL_HOME: toolHome },
      limits: { timeoutMs: 60_000, maxOutputBytes: 512 * 1024 },
    })
    if (removed.exitCode !== 0) {
      throw new MarketError(MARKET_ERROR.installFailed, `tool remove failed: ${(removed.stderr || removed.stdout).slice(0, 600)}`)
    }
  }

  /**
   * Install one entry from the current projection.
   *
   * The entry is resolved by key from the index, so a model or caller cannot
   * supply a URL or path. Archive extraction enforces the shared path-safety
   * limits. A newer version is installed beside the active one and never
   * activated silently.
   * @param key - projected entry key.
   * @param options - explicit build consent.
   * @returns the installed capability and activation state.
   */
  async install(
    key: string,
    options: { allowBuild?: boolean | undefined; publicKeyPem?: string | undefined } = {},
  ): Promise<InstallOutcome> {
    return await withLock(join(this.#layout.capabilities, 'operation.lock'), async () => {
      const entry = await this.#market.entry(key)
      if (entry === undefined) throw new MarketError(MARKET_ERROR.entryUnknown, `unknown market entry: ${key}`)
      if (entry.availability !== 'available') {
        throw new MarketError(MARKET_ERROR.entryUnavailable, entry.unavailable_reason ?? `entry is ${entry.availability}`)
      }
      const index = await this.index()
      const existing = index.capabilities.find(record => record.key === key)
      const duplicate = existing?.versions.find(version => version.sha256 === entry.asset.sha256)
      if (existing !== undefined && duplicate !== undefined) {
        if (duplicate.manifest.build?.required === true && !duplicate.build_executed && options.allowBuild === true) {
          const root = payloadPath(this.#layout, duplicate)
          await this.#build(duplicate, root)
          let built: CapabilityVersion = { ...duplicate, build_executed: true }
          if (existing.kind === 'tool' && !built.tool_registered) {
            const command = await this.#registerTool(built, root)
            built = {
              ...built,
              tool_registered: true,
              manifest: commandOf(built) === null ? { ...built.manifest, tools: [command] } : built.manifest,
            }
          }
          const versions = existing.versions.map(version => version.sha256 === built.sha256 ? built : version)
          const updated: CapabilityRecord = {
            ...existing,
            versions,
            active: existing.active ?? (buildSatisfied(built) ? built.sha256 : null),
          }
          const capabilities = index.capabilities.map(record => record.key === key ? updated : record)
          await this.#write({ schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities })
          await this.#audit({
            at: new Date().toISOString(), action: 'build', key, source_id: existing.source_id,
            version: built.version, sha256: built.sha256, scope: null, result: 'ok',
            detail: 'build executed for an already unpacked version',
          })
          return {
            capability: this.#view(updated, await this.#market.current(), await this.#projectTexts()),
            version: built,
            already_installed: true,
            activated: updated.active === built.sha256,
            pending_activation: false,
            requires_build: false,
          }
        }
        return {
          capability: this.#view(existing, await this.#market.current(), await this.#projectTexts()),
          version: duplicate,
          already_installed: true,
          activated: activeOf(existing)?.sha256 === entry.asset.sha256,
          pending_activation: false,
          requires_build: duplicate.manifest.build?.required === true && !duplicate.build_executed,
        }
      }
      const staging = join(this.#layout.capabilityStaging, `install-${Date.now()}-${randomBytes(4).toString('hex')}`)
      await mkdir(staging, { recursive: true, mode: 0o700 })
      let installedTarget: string | null = null
      let registered: CapabilityVersion | null = null
      try {
        const archive = join(staging, entry.asset.name)
        const received = entry.asset.url === null
          ? await this.#copyLocalAsset(entry, archive)
          : await this.#downloadAsset(entry, archive)
        if (received.sha256 !== entry.asset.sha256) {
          throw new MarketError(MARKET_ERROR.digestMismatch, `downloaded digest does not match ${entry.asset.name}`)
        }
        const verifiedSignature = verifyMarketSignature(received.sha256, entry.signature, options.publicKeyPem)
        if (verifiedSignature.status === 'invalid') {
          throw new MarketError(MARKET_ERROR.signatureInvalid, `signature verification failed for ${entry.asset.name}`)
        }
        const tree = join(staging, 'tree')
        await mkdir(tree, { recursive: true, mode: 0o700 })
        await extractArchive(await readFile(archive), entry.asset.name, tree)
        const root = await locateRoot(tree)
        const relativePath = `${safeSegment(entry.source_id)}-${entry.kind}-${safeSegment(entry.id)}/${safeSegment(entry.version)}-${entry.asset.sha256.slice(0, 12)}`
        const target = join(this.#layout.capabilityStore, relativePath)
        const buildRequired = entry.manifest.build?.required === true
        let buildExecuted = false
        if (buildRequired && options.allowBuild === true) {
          const scratch: CapabilityVersion = {
            version: entry.version,
            sha256: entry.asset.sha256,
            size: received.size,
            asset_name: entry.asset.name,
            source_sha: entry.source_sha,
            installed_at: new Date().toISOString(),
            path: relativePath,
            manifest: entry.manifest,
            signature: entry.signature,
            build_executed: false,
            tool_registered: false,
          }
          await this.#build(scratch, root)
          buildExecuted = true
        }
        let version: CapabilityVersion = {
          version: entry.version,
          sha256: entry.asset.sha256,
          size: received.size,
          asset_name: entry.asset.name,
          source_sha: entry.source_sha,
          installed_at: new Date().toISOString(),
          path: relativePath,
          manifest: entry.manifest,
          signature: verifiedSignature,
          build_executed: buildExecuted,
          tool_registered: false,
        }
        if (entry.kind === 'tool' && buildSatisfied(version)) {
          try {
            const command = await this.#registerTool(version, root)
            version = {
              ...version,
              tool_registered: true,
              manifest: commandOf(version) === null ? { ...version.manifest, tools: [command] } : version.manifest,
            }
            registered = version
          } catch (error) {
            if (error instanceof MarketError && error.code === MARKET_ERROR.runtimeNotInstalled) {
              // Keep the verified payload; activation will require a Runtime.
            } else {
              throw error
            }
          }
        }
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        if (await isDirectory(target)) await rm(target, { recursive: true, force: true })
        await rename(root, target)
        installedTarget = target
        const record: CapabilityRecord = {
          key,
          source_id: entry.source_id,
          source_label: entry.source_label,
          source_kind: entry.source_kind,
          kind: entry.kind,
          id: entry.id,
          name: entry.name,
          summary: entry.summary,
          versions: [...(existing?.versions ?? []), version],
          active: existing?.active ?? (buildSatisfied(version) ? version.sha256 : null),
          enabled: existing?.enabled ?? [],
          imports: existing?.imports ?? [],
        }
        const capabilities = index.capabilities.filter(item => item.key !== key)
        capabilities.push(record)
        capabilities.sort((left, right) => left.key.localeCompare(right.key, 'en'))
        await this.#write({ schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities })
        await this.#audit({
          at: new Date().toISOString(),
          action: buildExecuted ? 'build' : 'install',
          key,
          source_id: entry.source_id,
          version: entry.version,
          sha256: entry.asset.sha256,
          scope: null,
          result: 'ok',
          detail: buildExecuted ? 'build executed during install' : null,
        })
        return {
          capability: this.#view(record, await this.#market.current(), await this.#projectTexts()),
          version,
          already_installed: false,
          activated: record.active === version.sha256,
          pending_activation: existing?.active !== null && existing?.active !== undefined && existing.active !== version.sha256,
          requires_build: buildRequired && !buildExecuted,
        }
      } catch (error) {
        if (installedTarget !== null) await rm(installedTarget, { recursive: true, force: true })
        if (registered !== null && registered.tool_registered) {
          await this.#unregisterTool(commandOf(registered) ?? entry.id).catch(() => undefined)
        }
        await rm(staging, { recursive: true, force: true })
        await this.#audit({
          at: new Date().toISOString(),
          action: 'install',
          key,
          source_id: entry.source_id,
          version: entry.version,
          sha256: entry.asset.sha256,
          scope: null,
          result: 'failed',
          detail: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
        })
        throw error
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    })
  }

  /**
   * Activate one installed version, registering a Tool with the active Runtime.
   * @param key - capability key.
   * @param sha256 - optional version digest; defaults to the newest installed version.
   * @returns the updated capability view.
   */
  async activate(key: string, sha256?: string): Promise<CapabilityView> {
    return await withLock(join(this.#layout.capabilities, 'operation.lock'), async () => {
      const index = await this.index()
      let record = index.capabilities.find(item => item.key === key)
      if (record === undefined) throw new MarketError(MARKET_ERROR.capabilityNotInstalled, `capability is not installed: ${key}`)
      const latest = record.versions[record.versions.length - 1]
      let version = sha256 === undefined ? latest : record.versions.find(item => item.sha256 === sha256)
      if (version === undefined) throw new MarketError(MARKET_ERROR.capabilityVersionUnknown, `unknown version for ${key}`)
      if (!buildSatisfied(version)) throw new MarketError(MARKET_ERROR.buildRequired, 'the version requires an explicit build before activation')
      if (record.kind === 'tool' && !version.tool_registered) {
        const root = payloadPath(this.#layout, version)
        const command = await this.#registerTool(version, root)
        const registered: CapabilityVersion = {
          ...version,
          tool_registered: true,
          manifest: commandOf(version) === null ? { ...version.manifest, tools: [command] } : version.manifest,
        }
        version = registered
        const versions = record.versions.map(item => item.sha256 === registered.sha256 ? registered : item)
        record = { ...record, versions }
      }
      const updated: CapabilityRecord = { ...record, active: version.sha256 }
      const capabilities = index.capabilities.map(item => item.key === key ? updated : item)
      await this.#write({ schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities })
      await this.#audit({
        at: new Date().toISOString(), action: 'activate', key, source_id: record.source_id,
        version: version.version, sha256: version.sha256, scope: null, result: 'ok', detail: null,
      })
      return this.#view(updated, await this.#market.current(), await this.#projectTexts())
    })
  }

  /**
   * Remove a capability and every installed payload version.
   * @param key - capability key.
   * @param options - force skips the conservative project-reference block.
   */
  async uninstall(
    key: string,
    options: { force?: boolean | undefined } = {},
  ): Promise<{ key: string; removed_versions: string[]; references: string[] }> {
    return await withLock(join(this.#layout.capabilities, 'operation.lock'), async () => {
      const index = await this.index()
      const record = index.capabilities.find(item => item.key === key)
      if (record === undefined) throw new MarketError(MARKET_ERROR.capabilityNotInstalled, `capability is not installed: ${key}`)
      const texts = await this.#projectTexts()
      const references = this.#references(record, texts)
      if (references.length > 0 && options.force !== true) {
        throw new MarketError(MARKET_ERROR.capabilityProjectReferenced, `capability is referenced by ${references.join(', ')}; remove the dependency and re-lock first`)
      }
      const active = activeOf(record)
      if (record.kind === 'tool' && active !== null && active.tool_registered) {
        await this.#unregisterTool(commandOf(active) ?? record.id)
      }
      for (const version of record.versions) {
        await rm(payloadPath(this.#layout, version), { recursive: true, force: true })
      }
      const capabilities = index.capabilities.filter(item => item.key !== key)
      await this.#write({ schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities })
      await this.#audit({
        at: new Date().toISOString(), action: 'uninstall', key, source_id: record.source_id,
        version: active?.version ?? null, sha256: active?.sha256 ?? null, scope: null,
        result: 'ok', detail: references.length > 0 ? `forced despite ${references.join(', ')}` : null,
      })
      return { key, removed_versions: record.versions.map(version => version.version), references }
    })
  }

  /**
   * Enable one capability for a global, session or project scope.
   * @param key - capability key.
   * @param request - requested scope; project defaults to the current workspace digest.
   */
  async enable(key: string, request: ScopeRequest): Promise<CapabilityView> {
    return await withLock(join(this.#layout.capabilities, 'operation.lock'), async () => {
      const index = await this.index()
      const record = index.capabilities.find(item => item.key === key)
      if (record === undefined) throw new MarketError(MARKET_ERROR.capabilityNotInstalled, `capability is not installed: ${key}`)
      const active = activeOf(record)
      if (active === null) throw new MarketError(MARKET_ERROR.capabilityVersionUnknown, 'activate a version before enabling')
      if (!buildSatisfied(active)) throw new MarketError(MARKET_ERROR.buildRequired, 'the active version requires an explicit build first')
      if (record.kind === 'tool' && !active.tool_registered) {
        throw new MarketError(MARKET_ERROR.runtimeNotInstalled, 'the active Runtime is required before enabling a Tool')
      }
      const id = request.kind === 'global' ? null : request.id?.trim()
      if (request.kind === 'session' && (id === undefined || id === '')) {
        throw new MarketError(MARKET_ERROR.configInvalid, 'session scope requires an id')
      }
      const resolvedId = request.kind === 'project' ? this.projectDigest() : id ?? null
      const exists = record.enabled.some(scope => scope.kind === request.kind && scope.id === resolvedId)
      if (exists) return this.#view(record, await this.#market.current(), await this.#projectTexts())
      const scope: CapabilityScope = { kind: request.kind, id: resolvedId, enabled_at: new Date().toISOString() }
      const updated: CapabilityRecord = { ...record, enabled: [...record.enabled, scope] }
      const capabilities = index.capabilities.map(item => item.key === key ? updated : item)
      await this.#write({ schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities })
      await this.#audit({
        at: scope.enabled_at, action: 'enable', key, source_id: record.source_id,
        version: active.version, sha256: active.sha256,
        scope: resolvedId === null ? request.kind : `${request.kind}:${resolvedId}`, result: 'ok', detail: null,
      })
      return this.#view(updated, await this.#market.current(), await this.#projectTexts())
    })
  }

  /**
   * Remove one or all enable scopes; visibility changes immediately.
   * @param key - capability key.
   * @param request - scope to remove; omitted removes every scope.
   */
  async disable(key: string, request?: ScopeRequest): Promise<CapabilityView> {
    return await withLock(join(this.#layout.capabilities, 'operation.lock'), async () => {
      const index = await this.index()
      const record = index.capabilities.find(item => item.key === key)
      if (record === undefined) throw new MarketError(MARKET_ERROR.capabilityNotInstalled, `capability is not installed: ${key}`)
      const id = request === undefined || request.kind === 'global' ? null : request.kind === 'project' ? this.projectDigest() : request.id?.trim() ?? null
      const remaining = request === undefined
        ? []
        : record.enabled.filter(scope => !(scope.kind === request.kind && scope.id === id))
      const active = activeOf(record)
      const updated: CapabilityRecord = { ...record, enabled: remaining }
      const capabilities = index.capabilities.map(item => item.key === key ? updated : item)
      await this.#write({ schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities })
      await this.#audit({
        at: new Date().toISOString(), action: 'disable', key, source_id: record.source_id,
        version: active?.version ?? null, sha256: active?.sha256 ?? null,
        scope: request === undefined ? 'all' : `${request.kind}:${id ?? ''}`, result: 'ok', detail: null,
      })
      return this.#view(updated, await this.#market.current(), await this.#projectTexts())
    })
  }

  /**
   * Import the active capability into the project through public CLI `add`.
   * The application never writes `marqdo.yaml` or `marqdo.lock` itself.
   * @param key - capability key.
   * @param options - optional dependency alias.
   */
  async importToProject(key: string, options: { alias?: string | undefined } = {}): Promise<ImportOutcome> {
    const index = await this.index()
    const record = index.capabilities.find(item => item.key === key)
    if (record === undefined) throw new MarketError(MARKET_ERROR.capabilityNotInstalled, `capability is not installed: ${key}`)
    const active = activeOf(record)
    if (active === null) throw new MarketError(MARKET_ERROR.capabilityVersionUnknown, 'activate a version before importing')
    if (!buildSatisfied(active)) throw new MarketError(MARKET_ERROR.buildRequired, 'the version requires an explicit build first')
    if (record.kind !== 'ext') {
      throw new MarketError(MARKET_ERROR.importUnsupported, 'only an extension package can be imported as a project dependency')
    }
    const workspace = this.#workspace()
    if ((await readText(join(workspace, 'marqdo.yaml'))) === undefined) {
      throw new MarketError(MARKET_ERROR.projectManifestMissing, 'the workspace has no marqdo.yaml; initialize the project first')
    }
    const cli = await this.#cli()
    if (!cli) throw new MarketError(MARKET_ERROR.runtimeNotInstalled, 'install a Runtime before importing a project dependency')
    const alias = (options.alias ?? record.id).trim()
    if (!/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(alias)) {
      throw new MarketError(MARKET_ERROR.configInvalid, `invalid dependency alias: ${alias}`)
    }
    const path = payloadPath(this.#layout, active)
    const projectPath = `marqdo-vendor/${safeSegment(alias)}`
    const destination = resolve(join(workspace, projectPath))
    if (!isWithin(workspace, destination)) {
      throw new MarketError(MARKET_ERROR.configInvalid, `dependency destination escapes the workspace: ${projectPath}`)
    }
    if (await isDirectory(destination)) {
      throw new MarketError(MARKET_ERROR.importConflict, `project already contains ${projectPath}; remove it before importing again`)
    }
    try {
      await copyTree(path, destination, { maxFiles: 20_000 })
      const result = await runProcess(cli.bin, ['add', alias, '--path', `./${projectPath}`, '--json'], {
        cwd: workspace,
        limits: { timeoutMs: 60_000, maxOutputBytes: 512 * 1024 },
      })
      if (result.exitCode !== 0) {
        throw new MarketError(MARKET_ERROR.cliFailed, `marqdo add failed: ${(result.stderr || result.stdout).slice(0, 600)}`)
      }
      let manifest: string | null = null
      try {
        const parsed: unknown = JSON.parse(result.stdout)
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          const recordValue = parsed as Record<string, unknown>
          manifest = typeof recordValue.manifest === 'string' ? recordValue.manifest : null
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
      await this.#recordImport(record, {
        workspace, alias, path, project_path: projectPath, at: new Date().toISOString(),
      })
      await this.#audit({
        at: new Date().toISOString(), action: 'project-import', key, source_id: record.source_id,
        version: active.version, sha256: active.sha256, scope: alias, result: 'ok', detail: projectPath,
      })
      return { alias, path: projectPath, store_path: path, manifest, next: 'marqdo lock' }
    } catch (error) {
      await rm(destination, { recursive: true, force: true })
      throw error
    }
  }

  /** Persist one recorded project import and return its path. */
  async #recordImport(record: CapabilityRecord, item: CapabilityImport): Promise<string> {
    const index = await this.index()
    const current = index.capabilities.find(candidate => candidate.key === record.key)
    if (current === undefined) throw new MarketError(MARKET_ERROR.capabilityNotInstalled, `capability disappeared: ${record.key}`)
    const updated: CapabilityRecord = { ...current, imports: [...current.imports, item] }
    const capabilities = index.capabilities.map(candidate => candidate.key === record.key ? updated : candidate)
    await this.#write({ schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities })
    return item.path
  }

  /**
   * Generate the project lock through the public CLI `lock` command.
   * @returns the CLI's parsed JSON result and captured stderr.
   */
  async lockProject(): Promise<{ success: boolean; result: unknown; stdout: string; stderr: string }> {
    const workspace = this.#workspace()
    const cli = await this.#cli()
    if (!cli) throw new MarketError(MARKET_ERROR.runtimeNotInstalled, 'install a Runtime before locking a project')
    const result = await runProcess(cli.bin, ['lock', '--json'], {
      cwd: workspace,
      limits: { timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 },
    })
    let parsed: unknown = null
    try {
      parsed = result.stdout.trim() === '' ? null : JSON.parse(result.stdout)
    } catch {
      parsed = null
    }
    await this.#audit({
      at: new Date().toISOString(), action: 'project-lock', key: '', source_id: '',
      version: null, sha256: null, scope: workspace, result: result.exitCode === 0 ? 'ok' : 'failed',
      detail: result.stderr.slice(0, 300) || null,
    })
    if (result.exitCode !== 0) {
      throw new MarketError(MARKET_ERROR.cliFailed, `marqdo lock failed: ${(result.stderr || result.stdout).slice(0, 600)}`)
    }
    return { success: true, result: parsed, stdout: result.stdout, stderr: result.stderr }
  }

  /** Market entry matching one installed capability key. */
  async marketEntry(key: string): Promise<MarketEntry | undefined> {
    return await this.#market.entry(key)
  }

  /** Every configured source id referenced by an installed capability. */
  async installedSourceIds(): Promise<string[]> {
    return [...new Set((await this.index()).capabilities.map(record => record.source_id))]
  }

  /** Stable manifest for one capability version, used by tests and diagnostics. */
  static manifestOf(version: CapabilityVersion): MarketManifest {
    return version.manifest
  }
}

/** Key helper re-exported for callers that build capability keys. */
export { entryKey }
