/**
 * Application self-update over the published release contract.
 *
 * Update is explicit: check (rate-limited), preview the candidate, download to
 * staging, verify manifest/signature/platform/source identity, smoke the staged
 * tree, then atomically switch the active version pointer. The previous version
 * stays on disk for rollback. The application install tree is separate from
 * `MQDH_HOME`, so an update never changes the Marqdo runtime or user data.
 *
 * @module @marqdo/mqdh-harness/distribution/updater
 */

import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { constants } from 'node:fs'
import { access, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { withLock } from '../core/lock.ts'
import { runProcess } from '../core/process.ts'
import { readJson, writeJsonAtomic } from '../core/fsx.ts'
import type { MdhLayout } from '../core/home.ts'
import { extractTarGz } from '../core/tar.ts'
import type { EgressClient } from '../network/client.ts'
import { NetworkError } from '../network/client.ts'
import { detectPlatform } from '../platform/detect.ts'
import { discoverAppRelease, GiteaError } from '../release/gitea.ts'
import type { AppReleaseCandidate } from '../release/gitea.ts'
import { checkCompatibility, compareVersions } from '../release/manifest.ts'
import type { ReleaseChannel } from '../release/manifest.ts'
import { APP_VERSION } from '../version.ts'
import { installLayoutOf, isSafeVersionId, resolveInstallRoot } from './install-root.ts'
import type { InstallLayout } from './install-root.ts'

/** Persisted update-check schema. */
export const UPDATE_STATE_SCHEMA = 'marqdo.mqdh.update'

/** Active application-version pointer schema. */
export const APP_CURRENT_SCHEMA = 'marqdo.mqdh.app-current'

/** Minimum interval between automatic checks. */
export const DEFAULT_CHECK_INTERVAL_MS = 30 * 60 * 1000

/** One checked candidate. */
export interface UpdateCandidate {
  readonly version: string
  readonly tag: string
  readonly channel: ReleaseChannel
  readonly published_at: string
  readonly asset: { readonly name: string; readonly size: number; readonly sha256: string; readonly url: string }
  readonly source_sha: string
  readonly dsh_upstream_sha: string
  readonly node: string
  readonly signature: 'verified' | 'unsigned'
  readonly known_limits: readonly string[]
  /** Release notes from the trusted release body, or null. */
  readonly notes: string | null
  /** Official browser URL of the release page. */
  readonly release_url: string
}

/** Persisted update state. */
export interface UpdateState {
  readonly schema: typeof UPDATE_STATE_SCHEMA
  readonly schema_version: 1
  readonly channel: ReleaseChannel
  readonly checked_at: string | null
  readonly current: { readonly version: string; readonly install_id: string | null } | null
  readonly latest: UpdateCandidate | null
  readonly update_available: boolean
  readonly last_error: { readonly code: string; readonly message: string } | null
  readonly installed: readonly {
    readonly version: string
    readonly install_id: string
    readonly activated_at: string
    readonly source_sha: string
  }[]
}

/** Active version pointer. */
export interface AppCurrentPointer {
  readonly schema: typeof APP_CURRENT_SCHEMA
  readonly schema_version: 1
  readonly version: string
  readonly install_id: string
  readonly source_sha: string
  readonly previous: string | null
  readonly previous_version: string | null
  readonly updated_at: string
}

/** Update failure with a stable code. */
export class UpdateError extends Error {
  override name = 'UpdateError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Options for {@link AppUpdater}. */
export interface AppUpdaterOptions {
  readonly layout: MdhLayout
  readonly network: EgressClient
  readonly installRoot?: string | undefined
  readonly publicKeyPem?: string | undefined
  readonly runningVersion?: string | undefined
  readonly checkIntervalMs?: number | undefined
  /** Current Marqdo CLI version, used for compatibility evaluation. */
  readonly cliVersion?: () => Promise<string | null>
}

/** Default state for a never-checked installation. */
function emptyUpdateState(): UpdateState {
  return {
    schema: UPDATE_STATE_SCHEMA,
    schema_version: 1,
    channel: 'stable',
    checked_at: null,
    current: null,
    latest: null,
    update_available: false,
    last_error: null,
    installed: [],
  }
}

/** Project a release candidate into update state. */
function candidateOf(candidate: AppReleaseCandidate): UpdateCandidate {
  return {
    version: candidate.version,
    tag: candidate.tag,
    channel: candidate.channel,
    published_at: candidate.manifest.published_at,
    asset: candidate.asset,
    source_sha: candidate.manifest.app.source_sha,
    dsh_upstream_sha: candidate.manifest.app.dsh_upstream_sha,
    node: candidate.manifest.app.node,
    signature: candidate.signature.status,
    known_limits: candidate.manifest.known_limits,
    notes: candidate.notes,
    release_url: candidate.browser_url,
  }
}

/** The application updater. */
export class AppUpdater {
  readonly #layout: MdhLayout
  readonly #network: EgressClient
  readonly #root: string
  readonly #publicKeyPem: string | undefined
  readonly #runningVersion: string
  readonly #checkIntervalMs: number
  readonly #cliVersion: () => Promise<string | null>

  constructor(options: AppUpdaterOptions) {
    this.#layout = options.layout
    this.#network = options.network
    this.#root = resolveInstallRoot(options.installRoot)
    this.#publicKeyPem = options.publicKeyPem
    this.#runningVersion = options.runningVersion ?? APP_VERSION
    this.#checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS
    this.#cliVersion = options.cliVersion ?? (async () => null)
  }

  /** Install layout bound to the resolved root. */
  get installLayout(): InstallLayout {
    return installLayoutOf(this.#root)
  }

  /** Read the active application pointer. */
  async current(): Promise<AppCurrentPointer | null> {
    const pointer = await readJson<AppCurrentPointer>(this.installLayout.current)
    if (pointer === undefined || pointer.schema !== APP_CURRENT_SCHEMA || pointer.schema_version !== 1) return null
    if (!isSafeVersionId(pointer.install_id)) return null
    return pointer
  }

  /** Read the persisted update state. */
  async state(): Promise<UpdateState> {
    const raw = await readJson<Partial<UpdateState>>(join(this.#layout.config, 'update.json'))
    if (raw === undefined || raw.schema !== UPDATE_STATE_SCHEMA || raw.schema_version !== 1) return emptyUpdateState()
    return raw as UpdateState
  }

  /** Persist update state. */
  async #persist(state: UpdateState): Promise<void> {
    await writeJsonAtomic(join(this.#layout.config, 'update.json'), state)
  }

  /**
   * Check for an update. Network access is skipped when a recent result exists
   * unless `force` is set; a failed check never breaks the current install.
   * @param options - channel, force and cache interval.
   */
  async check(options: { channel?: ReleaseChannel | undefined; force?: boolean | undefined } = {}): Promise<UpdateState> {
    const previous = await this.state()
    const channel = options.channel ?? previous.channel
    const now = Date.now()
    if (options.force !== true && previous.checked_at !== null
      && now - Date.parse(previous.checked_at) < this.#checkIntervalMs) {
      return previous
    }
    const pointer = await this.current()
    const currentVersion = pointer?.version ?? this.#runningVersion
    const platform = await detectPlatform(this.#layout.home)
    try {
      const candidate = await discoverAppRelease(this.#network, {
        channel,
        ...(this.#publicKeyPem === undefined ? {} : { publicKeyPem: this.#publicKeyPem }),
      })
      const verdict = checkCompatibility(candidate.manifest, {
        target: platform.target,
        node: platform.node,
        glibc: platform.glibc,
        cliVersion: await this.#cliVersion(),
      })
      if (!verdict.compatible) {
        const state: UpdateState = {
          ...previous,
          channel,
          checked_at: new Date().toISOString(),
          current: { version: currentVersion, install_id: pointer?.install_id ?? null },
          latest: candidateOf(candidate),
          update_available: false,
          last_error: { code: 'update.incompatible', message: verdict.reasons.join('; ') },
        }
        await this.#persist(state)
        return state
      }
      const state: UpdateState = {
        ...previous,
        channel,
        checked_at: new Date().toISOString(),
        current: { version: currentVersion, install_id: pointer?.install_id ?? null },
        latest: candidateOf(candidate),
        update_available: compareVersions(candidate.version, currentVersion) > 0,
        last_error: null,
      }
      await this.#persist(state)
      return state
    } catch (error) {
      const mapped = mapUpdateError(error)
      const unavailable = mapped.code === 'update.http_403' || mapped.code === 'update.http_404'
      const state: UpdateState = {
        ...previous,
        channel,
        checked_at: new Date().toISOString(),
        current: { version: currentVersion, install_id: pointer?.install_id ?? null },
        latest: null,
        update_available: false,
        last_error: unavailable
          ? { code: 'update.unavailable', message: 'the application release channel is not publicly readable yet' }
          : { code: mapped.code, message: mapped.message },
      }
      await this.#persist(state)
      return state
    }
  }

  /**
   * Download, verify, smoke and activate one version.
   * @param options - exact version (or latest), channel and explicit confirmation.
   */
  async install(options: { version?: string | undefined; channel?: ReleaseChannel | undefined; confirm: boolean }): Promise<UpdateState> {
    if (options.confirm !== true) throw new UpdateError('update.confirmation_required', 'installation requires explicit confirmation')
    await mkdir(this.installLayout.root, { recursive: true, mode: 0o700 })
    return await withLock(join(this.installLayout.root, 'update.lock'), async () => {
      const state = await this.state()
      const channel = options.channel ?? state.channel
      const platform = await detectPlatform(this.#layout.home)
      let candidate: AppReleaseCandidate
      try {
        candidate = await discoverAppRelease(this.#network, {
          channel,
          ...(options.version === undefined ? {} : { version: options.version }),
          ...(this.#publicKeyPem === undefined ? {} : { publicKeyPem: this.#publicKeyPem }),
        })
      } catch (error) {
        throw mapUpdateError(error)
      }
      const verdict = checkCompatibility(candidate.manifest, {
        target: platform.target,
        node: platform.node,
        glibc: platform.glibc,
        cliVersion: await this.#cliVersion(),
      })
      if (!verdict.compatible) throw new UpdateError('update.incompatible', verdict.reasons.join('; '))
      const layout = this.installLayout
      await mkdir(layout.staging, { recursive: true, mode: 0o700 })
      await mkdir(layout.versions, { recursive: true, mode: 0o700 })
      const staging = join(layout.staging, `update-${randomBytes(6).toString('hex')}`)
      await mkdir(staging, { recursive: true, mode: 0o700 })
      try {
        const archive = join(staging, candidate.asset.name)
        let downloaded
        try {
          downloaded = await this.#network.download({
            purpose: 'update',
            url: candidate.asset.url,
            destination: archive,
            sha256: candidate.asset.sha256,
            size: candidate.asset.size,
          })
        } catch (error) {
          throw mapUpdateError(error)
        }
        if (downloaded.size !== candidate.asset.size) {
          throw new UpdateError('update.size_mismatch', `downloaded ${downloaded.size} bytes, expected ${candidate.asset.size}`)
        }
        const tree = join(staging, 'tree')
        await mkdir(tree, { recursive: true, mode: 0o700 })
        await extractTarGz(await readFile(archive), tree)
        const root = await locateTree(tree)
        await this.#verifyTree(root, candidate)
        await this.#smoke(root, candidate.version)
        const installId = `${candidate.version}-${candidate.asset.sha256.slice(0, 12)}`
        if (!isSafeVersionId(installId)) throw new UpdateError('update.invalid_version', 'install id is not path-safe')
        const target = join(layout.versions, installId)
        const existing = await stat(target).catch(() => undefined)
        if (existing === undefined) {
          await rename(root, target)
        } else if (!existing.isDirectory()) {
          throw new UpdateError('update.target_conflict', `install target is not a directory: ${target}`)
        }
        const pointer = await this.current()
        const next: AppCurrentPointer = {
          schema: APP_CURRENT_SCHEMA,
          schema_version: 1,
          version: candidate.version,
          install_id: installId,
          source_sha: candidate.manifest.app.source_sha,
          previous: pointer?.install_id ?? null,
          previous_version: pointer?.version ?? null,
          updated_at: new Date().toISOString(),
        }
        await writeJsonAtomic(layout.current, next)
        await rm(staging, { recursive: true, force: true })
        const installed = (state.installed.some(entry => entry.install_id === installId)
          ? state.installed
          : [...state.installed, {
            version: candidate.version,
            install_id: installId,
            activated_at: next.updated_at,
            source_sha: candidate.manifest.app.source_sha,
          }]).slice(-20)
        const updated: UpdateState = {
          ...state,
          channel,
          checked_at: new Date().toISOString(),
          current: { version: candidate.version, install_id: installId },
          latest: candidateOf(candidate),
          update_available: false,
          last_error: null,
          installed,
        }
        await this.#persist(updated)
        return updated
      } catch (error) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined)
        throw mapUpdateError(error)
      }
    })
  }

  /** Switch back to the previously activated version. */
  async rollback(options: { confirm: boolean }): Promise<AppCurrentPointer> {
    if (options.confirm !== true) throw new UpdateError('update.confirmation_required', 'rollback requires explicit confirmation')
    await mkdir(this.installLayout.root, { recursive: true, mode: 0o700 })
    return await withLock(join(this.installLayout.root, 'update.lock'), async () => {
      const pointer = await this.current()
      if (pointer === null || pointer.previous === null) throw new UpdateError('update.no_previous', 'no previous application version to roll back to')
      if (!isSafeVersionId(pointer.previous)) throw new UpdateError('update.invalid_version', 'previous version id is not path-safe')
      const target = join(this.installLayout.versions, pointer.previous)
      if (!await executablePath(join(target, 'scripts', 'mqdh.mjs'))) {
        throw new UpdateError('update.previous_missing', `previous version is missing: ${target}`)
      }
      const next: AppCurrentPointer = {
        ...pointer,
        version: pointer.previous_version ?? pointer.version,
        install_id: pointer.previous,
        previous: pointer.install_id,
        previous_version: pointer.version,
        updated_at: new Date().toISOString(),
      }
      await writeJsonAtomic(this.installLayout.current, next)
      const state = await this.state()
      await this.#persist({ ...state, current: { version: next.version, install_id: next.install_id } })
      return next
    })
  }

  /**
   * Remove the application install tree. User data under `MQDH_HOME` is kept.
   * @param options - explicit confirmation.
   */
  async uninstall(options: { confirm: boolean }): Promise<{ removed: string; data_preserved: string }> {
    if (options.confirm !== true) throw new UpdateError('update.confirmation_required', 'uninstall requires explicit confirmation')
    const layout = this.installLayout
    await rm(layout.versions, { recursive: true, force: true })
    await rm(layout.staging, { recursive: true, force: true })
    await rm(layout.current, { force: true })
    await rm(layout.root, { recursive: true, force: true }).catch(() => undefined)
    const wrapper = join(homedir(), '.local', 'bin', 'mqdh')
    const content = await readFile(wrapper, 'utf8').catch(() => '')
    if (content.includes(layout.root)) await rm(wrapper, { force: true })
    return { removed: layout.root, data_preserved: this.#layout.home }
  }

  /** Verify the extracted tree matches the signed manifest. */
  async #verifyTree(root: string, candidate: AppReleaseCandidate): Promise<void> {
    const sourceSha = (await readFile(join(root, 'SOURCE_SHA'), 'utf8').catch(() => '')).trim()
    if (sourceSha !== candidate.manifest.app.source_sha) {
      throw new UpdateError('update.source_mismatch', `SOURCE_SHA ${sourceSha || 'missing'} does not match manifest`)
    }
    const packageManifest = await readJson<{ version?: unknown }>(join(root, 'packages', 'marqdo', 'harness', 'package.json'))
    if (packageManifest?.version !== candidate.version) {
      throw new UpdateError('update.version_mismatch', `tree version ${String(packageManifest?.version)} does not match ${candidate.version}`)
    }
    if (!await executablePath(join(root, 'scripts', 'mqdh.mjs'))) {
      throw new UpdateError('update.entry_missing', 'archive does not contain scripts/mqdh.mjs')
    }
    if (!await executablePath(join(root, 'apps', 'cli', 'lib', 'bin.js'))) {
      throw new UpdateError('update.entry_missing', 'archive does not contain the built CLI launcher')
    }
  }

  /** Run the staged launcher with a private temporary home. */
  async #smoke(root: string, version: string): Promise<void> {
    const home = join(this.#layout.tmp, `update-smoke-${randomBytes(4).toString('hex')}`)
    await mkdir(home, { recursive: true, mode: 0o700 })
    try {
      const bundledNode = join(root, 'runtime', 'node')
      const runtime = await stat(bundledNode).then(info => info.isFile()).catch(() => false)
      const program = runtime ? bundledNode : process.execPath
      const result = await runProcess(program, [join(root, 'scripts', 'mqdh.mjs'), '--version'], {
        cwd: root,
        env: { MQDH_HOME: home, MQDH_SKIP_UPDATE_CHECK: '1' },
        limits: { timeoutMs: 60_000, maxOutputBytes: 256 * 1024 },
      })
      if (result.exitCode !== 0 || !result.stdout.includes(version)) {
        throw new UpdateError(
          'update.smoke_failed',
          `staged launcher failed: exit ${String(result.exitCode)} ${(result.stderr || result.stdout).slice(0, 300)}`,
        )
      }
    } finally {
      await rm(home, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/** Whether a path exists and is executable. */
async function executablePath(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

/** Select the single wrapper directory produced by the archive, when present. */
async function locateTree(tree: string): Promise<string> {
  const entries = await readdir(tree, { withFileTypes: true })
  const directories = entries.filter(entry => entry.isDirectory())
  if (entries.length === 1 && directories[0] !== undefined) return join(tree, directories[0].name)
  return tree
}

/** Map update failures into a stable code and message. */
export function mapUpdateError(error: unknown): UpdateError {
  if (error instanceof UpdateError) return error
  if (error instanceof NetworkError) return new UpdateError(`update.${error.code}`, error.message)
  if (error instanceof GiteaError) return new UpdateError(`update.${error.code}`, error.message)
  return new UpdateError('update.failed', error instanceof Error ? error.message : String(error))
}
