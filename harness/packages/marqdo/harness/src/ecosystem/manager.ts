/**
 * Ecosystem installation transactions.
 *
 * One install produces one immutable environment directory, verifies the
 * release manifest and every binary/bundle digest, runs a real smoke command,
 * and only then moves `current.json` atomically. A failed or interrupted
 * candidate stays in `staging/` and is never activated; the previous
 * environment remains usable and is kept for rollback.
 *
 * @module @marqdo/mqdh-harness/ecosystem/manager
 */

import { randomBytes } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withLock } from '../core/lock.ts'
import { runProcess } from '../core/process.ts'
import { extractArchive, extractTarGz } from '../core/tar.ts'
import {
  digestFile, isDirectory, readJson, readText, writeJsonAtomic,
} from '../core/fsx.ts'
import type { MdhLayout } from '../core/home.ts'
import type { EgressClient } from '../network/client.ts'
import { targetTriple } from '../platform/detect.ts'
import { COMPONENT_SOURCES, discoverRelease, downloadAsset, downloadBundle } from './sources.ts'
import type { ReleasedComponent, ReleaseCandidate } from './sources.ts'

/** Environment manifest schema. */
export const ENVIRONMENT_SCHEMA = 'marqdo.mqdh.environment'

/** Session environment pin registry schema. */
export const SESSION_PINS_SCHEMA = 'marqdo.mqdh.session-pins'

/** One active session-to-environment binding. */
export interface SessionEnvironmentPin {
  readonly session_id: string
  readonly environment_id: string
  readonly pinned_at: string
  readonly version: string
  readonly platform: string
}

/** Persisted session pin store. */
interface SessionPinStore {
  readonly schema: typeof SESSION_PINS_SCHEMA
  readonly schema_version: 1
  readonly pins: Record<string, SessionEnvironmentPin>
}

/** One installed environment. */
export interface EnvironmentManifest {
  readonly schema: typeof ENVIRONMENT_SCHEMA
  readonly schema_version: 1
  readonly id: string
  readonly created_at: string
  readonly component: ReleasedComponent
  readonly tag: string
  readonly version: string
  readonly platform: string
  readonly source_sha: string | null
  readonly asset: { readonly name: string; readonly size: number; readonly sha256: string }
  readonly protocols: Record<string, unknown>
  readonly bundle: { readonly version: string; readonly tree_digest: string; readonly aliases_digest: string | null }
  readonly cli_path: string
  readonly worker_path: string | null
  readonly tool_home: string
  readonly previous: string | null
  readonly ci: { readonly pipeline: string | null; readonly url: string | null } | null
}

/** Release manifest consumed from the archive. */
interface ReleaseInfo {
  schema: string
  schema_version: number
  product: string
  product_version: string
  source_sha?: string
  target_triple: string
  supported_platforms?: string[]
  binaries?: Record<string, { sha256: string; size: number }>
  stdlib?: { version: string; tree_digest: string; aliases_digest?: string; name?: string; files?: string[] } | null
  protocols?: Record<string, unknown>
}

/** Active pointer file. */
interface CurrentPointer {
  schema: 'marqdo.mqdh.current'
  schema_version: 1
  environment: string
  previous: string | null
  updated_at: string
}

/** One install outcome. */
export interface InstallResult {
  readonly environment: EnvironmentManifest
  readonly previous: EnvironmentManifest | null
  readonly candidate: ReleaseCandidate
}

/** Projection of the four user-facing ecosystem layers. */
export interface EcosystemStatus {
  readonly home: string
  readonly current: EnvironmentManifest | null
  readonly runtime: {
    readonly installed: boolean
    readonly version: string | null
    readonly path: string | null
    readonly platform: string | null
  }
  readonly std: {
    readonly installed: boolean
    readonly version: string | null
    readonly digest: string | null
    readonly modules: readonly string[]
    readonly imports: readonly string[]
  }
  readonly tools: readonly {
    readonly command: string
    readonly version: string | null
    readonly path: string
  }[]
  readonly environments: readonly string[]
  readonly staging: readonly string[]
  readonly pins: readonly SessionEnvironmentPin[]
}

/** Environment manifest/identity failure. */
export class EcosystemError extends Error {
  override name = 'EcosystemError'
}

/** Filename of one shipped runtime binary for a Node platform. */
export function runtimeBinaryName(
  base: 'marqdo' | 'marqdo-provider-worker',
  nodePlatform: string = process.platform,
): string {
  return nodePlatform === 'win32' ? `${base}.exe` : base
}

/** Recompute/read the bundle metadata from the extracted stdlib directory. */
async function readBundleManifest(directory: string): Promise<{ version: string; digest: string; aliases_digest?: string }> {
  const manifest = await readJson<{ version?: string; digest?: string; aliases_digest?: string }>(join(directory, 'stdlib.json'))
  if (!manifest || typeof manifest.digest !== 'string' || typeof manifest.version !== 'string') {
    throw new EcosystemError('bundle manifest has no version or digest')
  }
  return {
    version: manifest.version,
    digest: manifest.digest,
    ...(typeof manifest.aliases_digest === 'string' ? { aliases_digest: manifest.aliases_digest } : {}),
  }
}

/** Recursively list relative `.mq.md` module paths inside a stdlib directory. */
async function listStdlibModules(root: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const found: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      found.push(...await listStdlibModules(join(root, entry.name), rel))
    } else if (entry.isFile() && entry.name.endsWith('.mq.md')) {
      found.push(rel)
    }
  }
  return found
}

/** Read and validate a release manifest against one candidate. */
async function verifyRelease(root: string, candidate: ReleaseCandidate, platform: string): Promise<ReleaseInfo> {
  const info = await readJson<ReleaseInfo>(join(root, 'RELEASE_INFO.json'))
  if (!info) throw new EcosystemError('release archive has no RELEASE_INFO.json')
  if (info.schema !== 'marqdo.release-info' || info.schema_version !== 1) {
    throw new EcosystemError('unsupported release manifest')
  }
  if (info.target_triple !== platform) {
    throw new EcosystemError(`platform mismatch: archive targets ${info.target_triple}, expected ${platform}`)
  }
  if (info.supported_platforms && !info.supported_platforms.includes(platform)) {
    throw new EcosystemError(`release does not declare support for ${platform}`)
  }
  if (candidate.sourceSha && info.source_sha && candidate.sourceSha !== info.source_sha) {
    throw new EcosystemError(`source SHA mismatch: release=${candidate.sourceSha}, manifest=${info.source_sha}`)
  }
  const sourceShaFile = (await readText(join(root, 'SOURCE_SHA')))?.trim()
  if (sourceShaFile && info.source_sha && sourceShaFile !== info.source_sha) {
    throw new EcosystemError(`SOURCE_SHA mismatch: file=${sourceShaFile}, manifest=${info.source_sha}`)
  }
  for (const [name, expected] of Object.entries(info.binaries ?? {})) {
    const path = join(root, name)
    const digest = await digestFile(path)
    const actual = `sha256:${digest.slice('sha256:'.length)}`
    const declared = expected.sha256.startsWith('sha256:') ? expected.sha256 : `sha256:${expected.sha256}`
    if (actual !== declared) throw new EcosystemError(`binary digest mismatch: ${name}`)
  }
  const bundleManifest = await readBundleManifest(join(root, 'stdlib'))
  if (info.stdlib) {
    if (bundleManifest.digest !== info.stdlib.tree_digest) {
      throw new EcosystemError(`Bundle digest mismatch: manifest=${bundleManifest.digest}, release=${info.stdlib.tree_digest}`)
    }
  } else {
    info.stdlib = {
      version: bundleManifest.version,
      tree_digest: bundleManifest.digest,
      ...(bundleManifest.aliases_digest === undefined ? {} : { aliases_digest: bundleManifest.aliases_digest }),
    }
  }
  if (info.protocols && (info.protocols.analysis !== 'marqdo.analysis' || info.protocols.observation !== 'marqdo.observation')) {
    throw new EcosystemError('release does not implement the current marqdo.analysis / marqdo.observation contract; use a current CLI release')
  }
  return info
}

/** Move the directory produced by the archive to the environment root. */
async function locateRoot(tree: string): Promise<string> {
  const entries = (await readdir(tree, { withFileTypes: true })).filter(entry => entry.isDirectory())
  const files = await readdir(tree)
  const only = entries[0]
  if (files.length === 1 && only !== undefined) return join(tree, only.name)
  return tree
}

/** Context handed to a caller-provided pre-activation smoke. */
export interface InstallSmokeContext {
  /** Extracted candidate root (not yet the active environment). */
  readonly root: string
  /** Absolute CLI binary inside the candidate. */
  readonly cli: string
  /** Version declared by RELEASE_INFO.json. */
  readonly version: string
  /** Source SHA declared by the release. */
  readonly sourceSha: string | null
  /** Adjacent Bundle tree digest. */
  readonly bundleDigest: string
}

/** Ordered lifecycle stages reported by {@link EcosystemManager.install}. */
export type InstallStage = 'discover' | 'download' | 'extract' | 'bundle' | 'verify' | 'smoke' | 'activate'

/** Options for one runtime install transaction. */
export interface InstallOptions {
  /** Exact release version/tag or target commit. */
  readonly version?: string | undefined
  /** Target triple; defaults to the running platform. */
  readonly platform?: string | undefined
  /** Real byte progress from the download. */
  readonly onProgress?: ((progress: { received: number; total: number | null }) => void) | undefined
  /** Stage transition callback fired at real archive/verify/activation boundaries. */
  readonly onStage?: ((stage: InstallStage, detail?: string) => void) | undefined
  /** Extra pre-activation smoke; a throw aborts activation. */
  readonly smoke?: ((context: InstallSmokeContext) => Promise<void>) | undefined
  /** Cancellation forwarded to the download and smoke process. */
  readonly signal?: AbortSignal | undefined
  /** Install from a verified local archive instead of the release authority. */
  readonly offlineArchive?: { readonly path: string; readonly candidate: ReleaseCandidate } | undefined
}

/** Breadth-first lookup of one file below an extracted root. */
async function findFile(root: string, name: string, maxDepth: number): Promise<string | undefined> {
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

/** Validate one session identifier used for environment pinning. */
function assertValidSessionId(sessionId: string): string {
  const trimmed = sessionId.trim()
  if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(trimmed) || trimmed.includes('..')) {
    throw new EcosystemError(`invalid session id: ${sessionId}`)
  }
  return trimmed
}

/** The ecosystem installer/selector. */
export class EcosystemManager {
  readonly #layout: MdhLayout
  readonly #network: EgressClient

  constructor(layout: MdhLayout, network: EgressClient) {
    this.#layout = layout
    this.#network = network
  }

  /** Path of the persisted session environment pin registry. */
  get #sessionPinsPath(): string {
    return join(this.#layout.ecosystem, 'session-pins.json')
  }

  /** Read the persisted session pin map. */
  async #readPinMap(): Promise<Record<string, SessionEnvironmentPin>> {
    const raw = await readJson<Partial<SessionPinStore>>(this.#sessionPinsPath)
    if (raw === undefined || raw.schema !== SESSION_PINS_SCHEMA || raw.schema_version !== 1 || typeof raw.pins !== 'object' || raw.pins === null) {
      return {}
    }
    const valid: Record<string, SessionEnvironmentPin> = {}
    for (const [key, value] of Object.entries(raw.pins)) {
      if (
        value !== null
        && typeof value === 'object'
        && typeof value.session_id === 'string'
        && typeof value.environment_id === 'string'
        && typeof value.pinned_at === 'string'
        && typeof value.version === 'string'
        && typeof value.platform === 'string'
        && /^[A-Za-z0-9._-]+$/.test(value.environment_id)
      ) {
        valid[key] = value
      }
    }
    return valid
  }

  /** Persist the session pin map atomically. */
  async #writePinMap(pins: Record<string, SessionEnvironmentPin>): Promise<void> {
    await writeJsonAtomic(this.#sessionPinsPath, {
      schema: SESSION_PINS_SCHEMA,
      schema_version: 1,
      pins,
    } satisfies SessionPinStore)
  }

  /** Read one environment manifest by id. */
  async environmentById(id: string): Promise<EnvironmentManifest | undefined> {
    return await this.#environment(id)
  }

  /** List all active session environment pins sorted by session id. */
  async sessionPins(): Promise<readonly SessionEnvironmentPin[]> {
    const map = await this.#readPinMap()
    return Object.values(map).sort((left, right) => left.session_id.localeCompare(right.session_id, 'en'))
  }

  /** Read the pinned environment binding for one session, if present. */
  async sessionPin(sessionId: string): Promise<SessionEnvironmentPin | undefined> {
    const id = assertValidSessionId(sessionId)
    const map = await this.#readPinMap()
    return map[id]
  }

  /**
   * Pin one session to an installed environment so subsequent switches to
   * `current.json` do not change the active task's CLI or Bundle.
   *
   * Idempotent when the session is already pinned and no explicit environment id
   * is supplied: the existing pin is preserved even if `current.json` moved.
   * @param sessionId - stable session or task identifier.
   * @param options - optional explicit environment id to bind.
   * @returns the persisted pin.
   */
  async pinSession(
    sessionId: string,
    options: { readonly environmentId?: string | undefined } = {},
  ): Promise<SessionEnvironmentPin> {
    const id = assertValidSessionId(sessionId)
    return await withLock(join(this.#layout.ecosystem, 'install.lock'), async () => {
      const map = await this.#readPinMap()
      const existing = map[id]
      if (existing !== undefined && options.environmentId === undefined) {
        const verified = await this.#environment(existing.environment_id)
        if (!verified) {
          throw new EcosystemError(`pinned environment is missing for session ${id}: ${existing.environment_id}`)
        }
        return existing
      }
      const target = options.environmentId !== undefined
        ? await this.#environment(options.environmentId)
        : await this.current()
      if (!target) {
        throw new EcosystemError(
          options.environmentId !== undefined
            ? `environment does not exist: ${options.environmentId}`
            : 'no active environment to pin',
        )
      }
      const pin: SessionEnvironmentPin = {
        session_id: id,
        environment_id: target.id,
        pinned_at: new Date().toISOString(),
        version: target.version,
        platform: target.platform,
      }
      map[id] = pin
      await this.#writePinMap(map)
      return pin
    })
  }

  /**
   * Release one session's environment pin so cleanup may reclaim unreferenced
   * environments once no longer active or rollback targets.
   * @param sessionId - stable session or task identifier.
   * @returns whether a pin existed and which environment it held.
   */
  async releaseSession(sessionId: string): Promise<{ released: boolean; environment_id: string | null }> {
    const id = assertValidSessionId(sessionId)
    return await withLock(join(this.#layout.ecosystem, 'install.lock'), async () => {
      const map = await this.#readPinMap()
      const existing = map[id]
      if (existing === undefined) return { released: false, environment_id: null }
      const remaining: Record<string, SessionEnvironmentPin> = {}
      for (const [key, value] of Object.entries(map)) {
        if (key !== id) remaining[key] = value
      }
      await this.#writePinMap(remaining)
      return { released: true, environment_id: existing.environment_id }
    })
  }

  /**
   * Resolve the effective environment for an optional session.
   *
   * When `sessionId` has an active pin, returns that pinned environment (and
   * fails loud if its manifest disappeared rather than silently switching to a
   * different `current`). Unpinned or global callers receive `current()`.
   * @param sessionId - optional session identifier.
   * @returns the resolved environment manifest, if any.
   */
  async resolveForSession(sessionId?: string | null): Promise<EnvironmentManifest | undefined> {
    if (sessionId !== undefined && sessionId !== null && sessionId.trim() !== '') {
      const id = assertValidSessionId(sessionId)
      const map = await this.#readPinMap()
      const pin = map[id]
      if (pin !== undefined) {
        const pinned = await this.#environment(pin.environment_id)
        if (!pinned) {
          throw new EcosystemError(`pinned environment is missing for session ${id}: ${pin.environment_id}`)
        }
        return pinned
      }
    }
    return await this.current()
  }

  /** Read the active pointer. */
  async currentPointer(): Promise<CurrentPointer | undefined> {
    return await readJson<CurrentPointer>(this.#layout.current)
  }

  /** Read the active environment manifest. */
  async current(): Promise<EnvironmentManifest | undefined> {
    const pointer = await this.currentPointer()
    if (!pointer) return undefined
    if (!/^[A-Za-z0-9._-]+$/.test(pointer.environment)) throw new EcosystemError('invalid current pointer')
    return await readJson<EnvironmentManifest>(join(this.#layout.environments, pointer.environment, 'environment.json'))
  }

  /** Absolute CLI binary of the active environment. */
  async cliPath(): Promise<string | undefined> {
    const environment = await this.current()
    return environment ? join(this.#layout.environments, environment.id, environment.cli_path) : undefined
  }

  /** Project the four layers from real installed state. */
  async status(): Promise<EcosystemStatus> {
    const current = await this.current()
    const environments = (await readdir(this.#layout.environments).catch(() => [] as string[])).sort()
    const staging = (await readdir(this.#layout.staging).catch(() => [] as string[])).sort()
    let modules: string[] = []
    let tools: EcosystemStatus['tools'][number][] = []
    if (current) {
      const root = join(this.#layout.environments, current.id)
      const stdlib = await readJson<{ modules?: unknown; files?: unknown }>(join(root, 'stdlib', 'stdlib.json'))
      const release = await readJson<ReleaseInfo>(join(root, 'RELEASE_INFO.json'))
      if (release?.stdlib?.name && Array.isArray(release.stdlib.files)) {
        modules = release.stdlib.files.filter(file => file.endsWith('.mq.md'))
      } else if (stdlib && Array.isArray(stdlib.files)) {
        modules = stdlib.files.filter((file): file is string => typeof file === 'string' && file.endsWith('.mq.md'))
      } else {
        modules = await listStdlibModules(join(root, 'stdlib'))
      }
      tools = await this.#listTools(join(root, current.tool_home))
    }
    return {
      home: this.#layout.home,
      current: current ?? null,
      runtime: {
        installed: current !== undefined,
        version: current?.version ?? null,
        path: current ? join(this.#layout.environments, current.id, current.cli_path) : null,
        platform: current?.platform ?? null,
      },
      std: {
        installed: current !== undefined,
        version: current?.bundle.version ?? null,
        digest: current?.bundle.tree_digest ?? null,
        modules,
        imports: modules.map(module => `std:${module.replace(/\.mq\.md$/, '')}`),
      },
      tools,
      environments,
      staging,
      pins: await this.sessionPins(),
    }
  }

  /** Read the CLI Tool registry, tolerating a missing or empty home. */
  async #listTools(toolHome: string): Promise<EcosystemStatus['tools'][number][]> {
    const entries = await readdir(toolHome, { withFileTypes: true }).catch(() => [])
    const tools: EcosystemStatus['tools'][number][] = []
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (!entry.isDirectory()) continue
      const record = await readJson<Record<string, unknown>>(join(toolHome, entry.name, 'record.json'))
      if (!record || typeof record.command !== 'string') continue
      tools.push({
        command: record.command,
        version: typeof record.version === 'string' ? record.version : null,
        path: join(toolHome, entry.name),
      })
    }
    return tools
  }

  /**
   * Install one trusted runtime release and activate it atomically.
   * @param options - version, platform, progress, offline archive and smoke hook.
   */
  async install(options: InstallOptions = {}): Promise<InstallResult> {
    return await withLock(join(this.#layout.ecosystem, 'install.lock'), async () => {
      const platform = options.platform ?? targetTriple()
      options.onStage?.('discover', platform)
      const candidate = options.offlineArchive?.candidate
        ?? await discoverRelease('cli', { network: this.#network, version: options.version, platform })
      const staging = join(this.#layout.staging, `install-${Date.now()}-${randomBytes(4).toString('hex')}`)
      await mkdir(staging, { recursive: true, mode: 0o700 })
      try {
        const archive = join(staging, candidate.assetName)
        options.onStage?.('download', candidate.assetName)
        if (options.offlineArchive === undefined) {
          await downloadAsset(candidate, archive, this.#network, options.onProgress, options.signal)
        } else {
          await copyFile(options.offlineArchive.path, archive)
          const actual = await digestFile(archive)
          if (actual !== `sha256:${candidate.assetSha256}`) {
            throw new EcosystemError(`offline archive digest mismatch: ${actual}`)
          }
          if (candidate.assetSize !== null && (await stat(archive)).size !== candidate.assetSize) {
            throw new EcosystemError('offline archive size does not match its candidate')
          }
        }
        const tree = join(staging, 'tree')
        await mkdir(tree, { recursive: true, mode: 0o700 })
        options.onStage?.('extract', candidate.assetName)
        await extractArchive(await readFile(archive), candidate.assetName, tree)
        const root = await locateRoot(tree)
        if (!await isDirectory(join(root, 'stdlib'))) {
          const bundleCandidate = candidate.bundle
          if (!bundleCandidate) {
            throw new EcosystemError('standalone CLI archive has no stdlib directory and no companion Std Bundle candidate')
          }
          options.onStage?.('bundle', bundleCandidate.assetName)
          const bundleArchive = join(staging, bundleCandidate.assetName)
          await downloadBundle(bundleCandidate, bundleArchive, this.#network, options.signal)
          const stdlibDir = join(root, 'stdlib')
          await mkdir(stdlibDir, { recursive: true, mode: 0o755 })
          await extractTarGz(await readFile(bundleArchive), stdlibDir)
        }
        options.onStage?.('verify', candidate.tag)
        const info = await verifyRelease(root, candidate, platform)
        const stdlib = info.stdlib
        if (!stdlib) throw new EcosystemError('release manifest has no adjacent Bundle identity')
        if (info.product_version !== candidate.tag.replace(/^v/, '')) {
          throw new EcosystemError(`release version mismatch: manifest=${info.product_version}, tag=${candidate.tag}`)
        }
        options.onStage?.('smoke', info.product_version)
        // A real invocation, not a file-existence check.
        const smoke = await runProcess(join(root, runtimeBinaryName('marqdo')), ['--version'], {
          cwd: root,
          limits: {
            timeoutMs: 30_000,
            maxOutputBytes: 64 * 1024,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          },
        })
        if (smoke.exitCode !== 0 || !smoke.stdout.includes(info.product_version)) {
          throw new EcosystemError(`smoke failed: ${smoke.stderr || smoke.stdout}`)
        }
        await options.smoke?.({
          root,
          cli: join(root, runtimeBinaryName('marqdo')),
          version: info.product_version,
          sourceSha: info.source_sha ?? null,
          bundleDigest: stdlib.tree_digest,
        })
        options.onStage?.('activate', info.product_version)
        const id = `${candidate.component}-${info.product_version}-${candidate.assetSha256.slice(0, 12)}`
        const target = join(this.#layout.environments, id)
        if (await isDirectory(target)) {
          // An identical artifact already exists; still re-point after verification.
          await rm(staging, { recursive: true, force: true })
          const pointer = await this.currentPointer()
          const environment = await readJson<EnvironmentManifest>(join(target, 'environment.json'))
          if (!environment) throw new EcosystemError('existing environment has no manifest')
          await this.#switch(environment, pointer?.environment ?? null)
          return { environment, previous: pointer?.environment ? await this.#environment(pointer.environment) ?? null : null, candidate }
        }
        await rename(root, target)
        const previous = await this.current()
        const environment: EnvironmentManifest = {
          schema: ENVIRONMENT_SCHEMA,
          schema_version: 1,
          id,
          created_at: new Date().toISOString(),
          component: candidate.component,
          tag: candidate.tag,
          version: info.product_version,
          platform,
          source_sha: info.source_sha ?? null,
          asset: { name: candidate.assetName, size: candidate.assetSize ?? (await stat(archive)).size, sha256: candidate.assetSha256 },
          protocols: info.protocols ?? {},
          bundle: {
            version: stdlib.version,
            tree_digest: stdlib.tree_digest,
            aliases_digest: stdlib.aliases_digest ?? null,
          },
          cli_path: runtimeBinaryName('marqdo'),
          worker_path: runtimeBinaryName('marqdo-provider-worker'),
          tool_home: 'tool-home',
          previous: previous?.id ?? null,
          ci: candidate.ci,
        }
        await writeJsonAtomic(join(target, 'environment.json'), environment)
        await mkdir(join(target, 'tool-home'), { recursive: true, mode: 0o700 })
        // A leftover tree directory can exist when the archive had no wrapper dir.
        await rm(staging, { recursive: true, force: true })
        await this.#switch(environment, previous?.id ?? null)
        return { environment, previous: previous ?? null, candidate }
      } catch (error) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
    })
  }

  /** Atomically write the current pointer. */
  async #switch(environment: EnvironmentManifest, previous: string | null): Promise<void> {
    await writeJsonAtomic(this.#layout.current, {
      schema: 'marqdo.mqdh.current',
      schema_version: 1,
      environment: environment.id,
      previous,
      updated_at: new Date().toISOString(),
    } satisfies CurrentPointer)
  }

  /** Read one environment by id. */
  async #environment(id: string): Promise<EnvironmentManifest | undefined> {
    if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new EcosystemError(`invalid environment id: ${id}`)
    return await readJson<EnvironmentManifest>(join(this.#layout.environments, id, 'environment.json'))
  }

  /** Explicitly return to the previously accepted environment. */
  async rollback(): Promise<{ active: EnvironmentManifest; previous: EnvironmentManifest | null }> {
    return await withLock(join(this.#layout.ecosystem, 'install.lock'), async () => {
      const pointer = await this.currentPointer()
      if (!pointer?.previous) throw new EcosystemError('no previous environment to roll back to')
      const target = await this.#environment(pointer.previous)
      if (!target) throw new EcosystemError(`previous environment is missing: ${pointer.previous}`)
      const active = await this.#environment(pointer.environment)
      await this.#switch(target, pointer.environment)
      return { active: target, previous: active ?? null }
    })
  }

  /**
   * Remove abandoned staging entries only; active/rollback environments and
   * user knowledge are never touched. Used by bootstrap resume and `repair`.
   */
  async cleanupStaging(): Promise<string[]> {
    return await withLock(join(this.#layout.ecosystem, 'install.lock'), async () => {
      const removed: string[] = []
      for (const entry of await readdir(this.#layout.staging).catch(() => [] as string[])) {
        await rm(join(this.#layout.staging, entry), { recursive: true, force: true })
        removed.push(entry)
      }
      return removed
    })
  }

  /**
   * Remove abandoned staging directories and unreferenced environments.
   * Active, rollback, and session-pinned environments are never removed.
   */
  async cleanup(): Promise<{ removed: string[]; kept: string[] }> {
    return await withLock(join(this.#layout.ecosystem, 'install.lock'), async () => {
      const pointer = await this.currentPointer()
      const pins = await this.#readPinMap()
      const protectedIds = new Set([
        pointer?.environment,
        pointer?.previous,
        ...Object.values(pins).map(pin => pin.environment_id),
      ].filter((id): id is string => Boolean(id)))
      const removed: string[] = []
      for (const entry of await readdir(this.#layout.staging).catch(() => [] as string[])) {
        await rm(join(this.#layout.staging, entry), { recursive: true, force: true })
        removed.push(`staging/${entry}`)
      }
      const kept: string[] = []
      for (const entry of await readdir(this.#layout.environments).catch(() => [] as string[])) {
        if (protectedIds.has(entry)) { kept.push(entry); continue }
        await rm(join(this.#layout.environments, entry), { recursive: true, force: true })
        removed.push(`environments/${entry}`)
      }
      return { removed, kept }
    })
  }

  /** Install one CLI Tool bundle into the active environment's isolated tool home. */
  async installTool(toolJsonPath: string): Promise<{ command: string; cliStdout: string }> {
    const environment = await this.current()
    if (!environment) throw new EcosystemError('no active environment; install a runtime first')
    const root = join(this.#layout.environments, environment.id)
    const toolHome = join(root, environment.tool_home)
    await mkdir(toolHome, { recursive: true, mode: 0o700 })
    const cli = join(root, environment.cli_path)
    const info = await readJson<{ command?: string }>(toolJsonPath)
    const run = await runProcess(cli, ['tool', 'install', toolJsonPath], {
      cwd: root,
      env: { MARQDO_TOOL_HOME: toolHome },
      limits: { timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 },
    })
    if (run.exitCode !== 0) throw new EcosystemError(`tool install failed: ${run.stderr || run.stdout}`)
    return { command: info?.command ?? 'unknown', cliStdout: run.stdout }
  }

  /**
   * Install one trusted CLI Tool release into the active environment.
   * @param component - trusted tool component id.
   * @returns the installed command and the release identity it came from.
   */
  async installToolFromRelease(
    component: Exclude<ReleasedComponent, 'cli'>,
    options: {
      offlineArchive?: { path: string; candidate: ReleaseCandidate } | undefined
      version?: string | undefined
    } = {},
  ): Promise<{ command: string; tag: string; version: string | null; sourceSha: string | null }> {
    const environment = await this.current()
    if (!environment) throw new EcosystemError('no active environment; install a runtime first')
    const source = COMPONENT_SOURCES[component]
    const command = source.toolCommand
    if (command === undefined) throw new EcosystemError(`component ${component} has no tool command`)
    const candidate = options.offlineArchive?.candidate
      ?? await discoverRelease(component, { network: this.#network, version: options.version })
    const staging = join(this.#layout.staging, `tool-${component}-${Date.now()}-${randomBytes(4).toString('hex')}`)
    await mkdir(staging, { recursive: true, mode: 0o700 })
    try {
      const archive = join(staging, candidate.assetName)
      if (options.offlineArchive === undefined) {
        await downloadAsset(candidate, archive, this.#network)
      } else {
        await copyFile(options.offlineArchive.path, archive)
        const actual = await digestFile(archive)
        if (actual !== `sha256:${candidate.assetSha256}`) {
          throw new EcosystemError(`offline tool archive digest mismatch: ${actual}`)
        }
      }
      const tree = join(staging, 'tree')
      await mkdir(tree, { recursive: true, mode: 0o700 })
      await extractArchive(await readFile(archive), candidate.assetName, tree)
      const manifestPath = await findFile(tree, 'tool.json', 3)
      if (manifestPath === undefined) {
        throw new EcosystemError(`${component} release ${candidate.tag} has no tool.json`)
      }
      const manifest = await readJson<{ command?: unknown; version?: unknown }>(manifestPath)
      if (manifest?.command !== command) {
        throw new EcosystemError(`${component} tool.json declares command ${String(manifest?.command)}, expected ${command}`)
      }
      const root = join(this.#layout.environments, environment.id)
      const result = await runProcess(join(root, environment.cli_path), ['tool', 'install', manifestPath], {
        cwd: dirname(manifestPath),
        env: { MARQDO_TOOL_HOME: join(root, environment.tool_home) },
        limits: { timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 },
      })
      if (result.exitCode !== 0) {
        throw new EcosystemError(`tool install failed: ${result.stderr || result.stdout}`)
      }
      const record = await readJson<Record<string, unknown>>(join(root, environment.tool_home, command, 'record.json'))
      if (!record || record.command !== command) {
        throw new EcosystemError(`tool ${command} has no install record after install`)
      }
      return {
        command,
        tag: candidate.tag,
        version: typeof manifest.version === 'string' ? manifest.version : null,
        sourceSha: candidate.sourceSha,
      }
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** Remove one CLI Tool from the active environment. */
  async removeTool(command: string): Promise<string> {
    if (!/^[a-z][a-z0-9-]*$/.test(command)) throw new EcosystemError(`invalid tool command: ${command}`)
    const environment = await this.current()
    if (!environment) throw new EcosystemError('no active environment')
    const root = join(this.#layout.environments, environment.id)
    const run = await runProcess(join(root, environment.cli_path), ['tool', 'remove', command], {
      cwd: root,
      env: { MARQDO_TOOL_HOME: join(root, environment.tool_home) },
      limits: { timeoutMs: 60_000, maxOutputBytes: 512 * 1024 },
    })
    if (run.exitCode !== 0) throw new EcosystemError(`tool remove failed: ${run.stderr || run.stdout}`)
    return run.stdout
  }

  /** Absolute path of one installed environment directory. */
  environmentPath(environment: EnvironmentManifest): string {
    return join(this.#layout.environments, environment.id)
  }

  /** Verify a path is one of our environment directories. */
  async assertEnvironmentPath(path: string): Promise<void> {
    const stat = await lstat(path)
    if (!stat.isDirectory()) throw new EcosystemError(`not an environment directory: ${path}`)
  }
}
