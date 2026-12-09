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

import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { constants } from 'node:fs'
import { access, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withLock } from '../core/lock.ts'
import { runProcess } from '../core/process.ts'
import { canonicalJson } from '../release/manifest.ts'
import { readJson, writeJsonAtomic } from '../core/fsx.ts'
import type { MdhLayout } from '../core/home.ts'
import { extractTarGz } from '../core/tar.ts'
import type { EgressClient } from '../network/client.ts'
import { NetworkError } from '../network/client.ts'
import { detectPlatform } from '../platform/detect.ts'
import { discoverAppRelease, GiteaError } from '../release/gitea.ts'
import type { AppReleaseCandidate } from '../release/gitea.ts'
import { PublicIndexError } from '../release/public-index.ts'
import { checkCompatibility, compareVersions } from '../release/manifest.ts'
import type { ReleaseChannel } from '../release/manifest.ts'
import { APP_VERSION } from '../version.ts'
import { installLayoutOf, isSafeVersionId, resolveInstallRoot } from './install-root.ts'
import type { InstallLayout } from './install-root.ts'
import {
  APP_CURRENT_SCHEMA, APP_CURRENT_SCHEMA_VERSION, nodeBinaryPath, nodeLayerIdentity, nodeLayerPath,
  readAppCurrentPointer,
} from './install-state.ts'
import type { AppCurrentPointer, NodeLayerIdentity } from './install-state.ts'

export { APP_CURRENT_SCHEMA, APP_CURRENT_SCHEMA_VERSION } from './install-state.ts'
export type { AppCurrentPointer, NodeLayerIdentity } from './install-state.ts'

/** Persisted update-check schema. */
export const UPDATE_STATE_SCHEMA = 'marqdo.mqdh.update'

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
  /** Node version range declared by the manifest. */
  readonly node: string
  /** Independently published Node layer this release was verified against, or null. */
  readonly node_layer: {
    readonly version: string
    readonly name: string
    readonly size: number
    readonly sha256: string
    readonly url: string
  } | null
  readonly signature: 'verified' | 'unsigned'
  readonly known_limits: readonly string[]
  /** Release notes from the trusted release body, or null. */
  readonly notes: string | null
  /** Official browser URL of the release page. */
  readonly release_url: string
}

/** Authorization plan schema. */
export const UPDATE_PLAN_SCHEMA = 'marqdo.mqdh.update-plan'

/**
 * One precise update the user can authorize.
 *
 * The id covers the baseline, the exact target bytes and the Node layer, so a
 * changed release, a changed active pointer or a new dependency invalidates an
 * earlier confirmation. The plan is a preview only; installation re-reads and
 * re-verifies the same identities under the update lock.
 */
export interface UpdatePlan {
  readonly schema: typeof UPDATE_PLAN_SCHEMA
  readonly schema_version: 1
  readonly plan_id: string
  readonly generated_at: string
  readonly channel: ReleaseChannel
  readonly baseline: {
    readonly version: string | null
    readonly install_id: string | null
    readonly node: NodeLayerIdentity | null
  }
  readonly target: {
    readonly version: string
    readonly tag: string
    readonly asset: { readonly name: string; readonly size: number; readonly sha256: string }
    readonly node: NodeLayerIdentity | null
    readonly release_url: string
  }
  readonly restart_required: boolean
  readonly disk_bytes: number
  readonly steps: readonly string[]
}

/** Compute the stable id of one plan; generation time is not part of its identity. */
function planIdOf(plan: Omit<UpdatePlan, 'plan_id' | 'generated_at'>): string {
  return createHash('sha256').update(canonicalJson(plan), 'utf8').digest('hex')
}

/** Deduplicated update notification persisted across checks. */
export interface UpdateNotification {
  readonly id: string
  readonly version: string
  readonly tag: string
  readonly asset_sha256: string
  readonly status: 'pending' | 'seen' | 'dismissed' | 'installed'
  readonly first_seen_at: string
  readonly last_seen_at: string
  readonly dismissed_at: string | null
}

/** Reconciliation summary between persisted update state and preserved install assets. */
export interface UpdateReconciliation {
  readonly reconciled_at: string
  readonly current_install_id: string | null
  readonly previous_install_id: string | null
  readonly preserved_versions: readonly string[]
  readonly duplicate_install_skipped: boolean
  readonly dangling_records: readonly string[]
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
  readonly notification: UpdateNotification | null
  readonly reconciliation: UpdateReconciliation | null
  /** The plan a caller last previewed, or null when none was generated. */
  readonly plan: UpdatePlan | null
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
  /** Optional public release index origin override (defaults to marqdo.com). */
  readonly publicIndexOrigin?: string | undefined
  /** Optional maximum accepted age of a public snapshot in milliseconds. */
  readonly indexMaxAgeMs?: number | undefined
  /** Optional clock override for deterministic index freshness tests. */
  readonly now?: (() => number) | undefined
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
    notification: null,
    reconciliation: null,
    plan: null,
  }
}

/** Compute the stable deduplication identifier for one candidate release. */
function notificationIdOf(candidate: Pick<UpdateCandidate, 'version' | 'asset'>): string {
  return `${candidate.version}:${candidate.asset.sha256}`
}

/** Reconcile the notification state after one release check. */
function nextNotification(
  previous: UpdateNotification | null,
  latest: UpdateCandidate | null,
  updateAvailable: boolean,
  nowIso: string,
): UpdateNotification | null {
  if (latest === null) return previous
  const id = notificationIdOf(latest)
  if (!updateAvailable) {
    if (previous !== null && previous.id === id) {
      return { ...previous, status: 'installed', last_seen_at: nowIso }
    }
    return previous
  }
  if (previous !== null && previous.id === id) {
    return { ...previous, last_seen_at: nowIso }
  }
  return {
    id,
    version: latest.version,
    tag: latest.tag,
    asset_sha256: latest.asset.sha256,
    status: 'pending',
    first_seen_at: nowIso,
    last_seen_at: nowIso,
    dismissed_at: null,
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
    node_layer: candidate.node_asset === null ? null : {
      version: candidate.node_asset.version,
      name: candidate.node_asset.name,
      size: candidate.node_asset.size,
      sha256: candidate.node_asset.sha256,
      url: candidate.node_asset.url,
    },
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
  readonly #publicIndexOrigin: string | undefined
  readonly #indexMaxAgeMs: number | undefined
  readonly #now: (() => number) | undefined
  readonly #cliVersion: () => Promise<string | null>

  constructor(options: AppUpdaterOptions) {
    this.#layout = options.layout
    this.#network = options.network
    this.#root = resolveInstallRoot(options.installRoot)
    this.#publicKeyPem = options.publicKeyPem
    this.#runningVersion = options.runningVersion ?? APP_VERSION
    this.#checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS
    this.#publicIndexOrigin = options.publicIndexOrigin
    this.#indexMaxAgeMs = options.indexMaxAgeMs
    this.#now = options.now
    this.#cliVersion = options.cliVersion ?? (async () => null)
  }

  /** Install layout bound to the resolved root. */
  get installLayout(): InstallLayout {
    return installLayoutOf(this.#root)
  }

  /** Read the active application + Node pointer. */
  async current(): Promise<AppCurrentPointer | null> {
    return await readAppCurrentPointer(this.installLayout)
  }

  /** Read the persisted update state. */
  async state(): Promise<UpdateState> {
    const raw = await readJson<Partial<UpdateState>>(join(this.#layout.config, 'update.json'))
    if (raw === undefined || raw.schema !== UPDATE_STATE_SCHEMA || raw.schema_version !== 1) return emptyUpdateState()
    return {
      ...emptyUpdateState(),
      ...raw,
      installed: Array.isArray(raw.installed) ? raw.installed : [],
      notification: raw.notification ?? null,
      reconciliation: raw.reconciliation ?? null,
      plan: raw.plan ?? null,
    }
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
        ...(this.#publicIndexOrigin === undefined ? {} : { publicIndexOrigin: this.#publicIndexOrigin }),
        ...(this.#indexMaxAgeMs === undefined ? {} : { indexMaxAgeMs: this.#indexMaxAgeMs }),
        ...(this.#now === undefined ? {} : { now: this.#now }),
      })
      const verdict = checkCompatibility(candidate.manifest, {
        target: platform.target,
        node: platform.node,
        glibc: platform.glibc,
        cliVersion: await this.#cliVersion(),
      })
      if (!verdict.compatible) {
        const nowIso = new Date().toISOString()
        const state: UpdateState = {
          ...previous,
          channel,
          checked_at: nowIso,
          current: { version: currentVersion, install_id: pointer?.install_id ?? null },
          latest: candidateOf(candidate),
          update_available: false,
          last_error: { code: 'update.incompatible', message: verdict.reasons.join('; ') },
        }
        await this.#persist(state)
        return state
      }
      const nowIso = new Date().toISOString()
      const projected = candidateOf(candidate)
      const updateAvailable = compareVersions(candidate.version, currentVersion) > 0
      const state: UpdateState = {
        ...previous,
        channel,
        checked_at: nowIso,
        current: { version: currentVersion, install_id: pointer?.install_id ?? null },
        latest: projected,
        update_available: updateAvailable,
        last_error: null,
        notification: nextNotification(previous.notification, projected, updateAvailable, nowIso),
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
   * Resolve the exact update the user would authorize.
   *
   * A plan reports the current baseline, the target application bytes, the
   * Node layer (new or reused), disk demand, restart requirement and the steps
   * installation performs. Its id is the authorization identity; installation
   * rejects a plan whose baseline or target no longer matches.
   * @param options - channel, optional exact version.
   * @returns the previewed plan, also persisted as `state.plan`.
   */
  async plan(options: { channel?: ReleaseChannel | undefined; version?: string | undefined } = {}): Promise<UpdatePlan> {
    const state = await this.state()
    const channel = options.channel ?? state.channel
    const candidate = await this.#discover(channel, options.version)
    const pointer = await this.current()
    const plan = this.#buildPlan(candidate, pointer, channel)
    await this.#persist({ ...state, channel, plan })
    return plan
  }

  /** Discover one compatible candidate and translate transport failures. */
  async #discover(channel: ReleaseChannel, version?: string): Promise<AppReleaseCandidate> {
    const platform = await detectPlatform(this.#layout.home)
    let candidate: AppReleaseCandidate
    try {
      candidate = await discoverAppRelease(this.#network, {
        channel,
        ...(version === undefined ? {} : { version }),
        ...(this.#publicKeyPem === undefined ? {} : { publicKeyPem: this.#publicKeyPem }),
        ...(this.#publicIndexOrigin === undefined ? {} : { publicIndexOrigin: this.#publicIndexOrigin }),
        ...(this.#indexMaxAgeMs === undefined ? {} : { indexMaxAgeMs: this.#indexMaxAgeMs }),
        ...(this.#now === undefined ? {} : { now: this.#now }),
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
    return candidate
  }

  /** Build the deterministic plan for one candidate and baseline. */
  #buildPlan(candidate: AppReleaseCandidate, pointer: AppCurrentPointer | null, channel: ReleaseChannel): UpdatePlan {
    const asset = candidate.node_asset
    const targetNode = asset === null
      ? pointer?.node ?? null
      : nodeLayerIdentity({ version: asset.version, target: candidate.manifest.platform.target, sha256: asset.sha256 })
    const baselineVersion = pointer?.version ?? this.#runningVersion
    const steps = [
      'verify the release manifest, signature, platform and source identity',
      'download and verify the application archive',
      ...(asset === null ? [] : ['download and verify the Node runtime layer']),
      'extract the candidate and verify its entries and source identity',
      'smoke the staged launcher with the resolved Node binary',
      'atomically switch the application + Node pointer',
    ]
    const identity: Omit<UpdatePlan, 'plan_id' | 'generated_at'> = {
      schema: UPDATE_PLAN_SCHEMA,
      schema_version: 1,
      channel,
      baseline: {
        version: pointer?.version ?? baselineVersion,
        install_id: pointer?.install_id ?? null,
        node: pointer?.node ?? null,
      },
      target: {
        version: candidate.version,
        tag: candidate.tag,
        asset: { name: candidate.asset.name, size: candidate.asset.size, sha256: candidate.asset.sha256 },
        node: targetNode,
        release_url: candidate.browser_url,
      },
      restart_required: true,
      disk_bytes: candidate.asset.size
        + (candidate.node_asset !== null && pointer?.node?.install_id !== targetNode?.install_id ? candidate.node_asset.size : 0),
      steps,
    }
    return {
      ...identity,
      generated_at: new Date().toISOString(),
      plan_id: planIdOf(identity),
    }
  }

  /**
   * Download, verify, smoke and activate one version.
   *
   * Without an explicit plan the installation computes and records the exact
   * plan under the update lock, so the bytes it verifies and activates are the
   * same preview a caller would have shown. A caller that did show a plan must
   * pass its id; a changed baseline or target then fails before any download.
   * @param options - exact version (or latest), channel, confirmation and plan id.
   */
  async install(options: {
    version?: string | undefined
    channel?: ReleaseChannel | undefined
    confirm: boolean
    plan?: string | undefined
  }): Promise<UpdateState> {
    if (options.confirm !== true) throw new UpdateError('update.confirmation_required', 'installation requires explicit confirmation')
    await mkdir(this.installLayout.root, { recursive: true, mode: 0o700 })
    return await withLock(join(this.installLayout.root, 'update.lock'), async () => {
      const state = await this.state()
      const channel = options.channel ?? state.channel
      const candidate = await this.#discover(channel, options.version)
      const layout = this.installLayout
      const pointer = await this.current()
      const plan = this.#buildPlan(candidate, pointer, channel)
      if (options.plan !== undefined && options.plan !== plan.plan_id) {
        throw new UpdateError(
          'update.plan_changed',
          `the authorized plan ${options.plan} no longer matches ${plan.plan_id}; review the new baseline/target and confirm again`,
        )
      }
      await mkdir(layout.staging, { recursive: true, mode: 0o700 })
      await mkdir(layout.versions, { recursive: true, mode: 0o700 })
      const installId = `${candidate.version}-${candidate.asset.sha256.slice(0, 12)}`
      if (!isSafeVersionId(installId)) throw new UpdateError('update.invalid_version', 'install id is not path-safe')
      const target = join(layout.versions, installId)
      const existing = await stat(target).catch(() => undefined)
      const projected = candidateOf(candidate)
      if (existing !== undefined && !existing.isDirectory()) {
        throw new UpdateError('update.target_conflict', `install target is not a directory: ${target}`)
      }
      const node = candidate.node_asset === null ? null : await this.#ensureNodeLayer(candidate, layout)
      if (candidate.node_asset !== null && node === null) {
        throw new UpdateError('update.node_missing', `release declares Node layer ${candidate.node_asset.name} but it was not installed`)
      }
      const nodeIdentity = node?.identity ?? pointer?.node ?? null
      const nodeBinary = node?.binary ?? (nodeIdentity === null ? null : nodeBinaryPath(nodeLayerPath(layout, nodeIdentity)))
      if (nodeBinary !== null && !await executablePath(nodeBinary)) {
        throw new UpdateError('update.node_missing', `the Node layer for ${nodeIdentity?.install_id ?? 'the active combination'} is missing`)
      }
      let duplicateSkipped = false
      if (existing !== undefined) {
        // Deduplicate installation: if the verified version tree is already
        // preserved on disk, reuse it without re-downloading or deleting history.
        let verifiedExisting = false
        try {
          await this.#verifyTree(target, candidate)
          verifiedExisting = true
        } catch {
          verifiedExisting = false
        }
        if (verifiedExisting) {
          duplicateSkipped = true
          const nowIso = new Date().toISOString()
          if (pointer?.install_id !== installId || pointer?.node?.install_id !== nodeIdentity?.install_id) {
            await this.#smoke(target, candidate.version, nodeBinary)
            const next: AppCurrentPointer = {
              schema: APP_CURRENT_SCHEMA,
              schema_version: APP_CURRENT_SCHEMA_VERSION,
              version: candidate.version,
              install_id: installId,
              source_sha: candidate.manifest.app.source_sha,
              node: nodeIdentity,
              plan_id: plan.plan_id,
              previous: pointer?.install_id ?? null,
              previous_version: pointer?.version ?? null,
              previous_node: pointer?.node ?? null,
              updated_at: nowIso,
            }
            await writeJsonAtomic(layout.current, next)
          }
          const activePointer = await this.current()
          const preserved = await this.#listPreservedVersions()
          const installed = deduplicateInstalled(state.installed, {
            version: candidate.version,
            install_id: installId,
            activated_at: activePointer?.updated_at ?? nowIso,
            source_sha: candidate.manifest.app.source_sha,
          })
          const dangling = installed
            .map(entry => entry.install_id)
            .filter(id => !preserved.includes(id))
          const updated: UpdateState = {
            ...state,
            channel,
            checked_at: nowIso,
            current: { version: candidate.version, install_id: installId },
            latest: projected,
            update_available: false,
            last_error: null,
            installed,
            notification: nextNotification(state.notification, projected, false, nowIso),
            plan,
            reconciliation: {
              reconciled_at: nowIso,
              current_install_id: activePointer?.install_id ?? installId,
              previous_install_id: activePointer?.previous ?? null,
              preserved_versions: preserved,
              duplicate_install_skipped: duplicateSkipped,
              dangling_records: dangling,
            },
          }
          await this.#persist(updated)
          return updated
        }
      }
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
        await this.#smoke(root, candidate.version, nodeBinary)
        await this.#markComplete(root)
        if (existing === undefined) {
          await rename(root, target)
        } else {
          await rm(target, { recursive: true, force: true })
          await rename(root, target)
        }
        const nowIso = new Date().toISOString()
        const next: AppCurrentPointer = {
          schema: APP_CURRENT_SCHEMA,
          schema_version: APP_CURRENT_SCHEMA_VERSION,
          version: candidate.version,
          install_id: installId,
          source_sha: candidate.manifest.app.source_sha,
          node: nodeIdentity,
          plan_id: plan.plan_id,
          previous: pointer?.install_id ?? null,
          previous_version: pointer?.version ?? null,
          previous_node: pointer?.node ?? null,
          updated_at: nowIso,
        }
        await writeJsonAtomic(layout.current, next)
        await rm(staging, { recursive: true, force: true })
        const preserved = await this.#listPreservedVersions()
        const installed = deduplicateInstalled(state.installed, {
          version: candidate.version,
          install_id: installId,
          activated_at: next.updated_at,
          source_sha: candidate.manifest.app.source_sha,
        })
        const dangling = installed
          .map(entry => entry.install_id)
          .filter(id => !preserved.includes(id))
        const updated: UpdateState = {
          ...state,
          channel,
          checked_at: nowIso,
          current: { version: candidate.version, install_id: installId },
          latest: projected,
          update_available: false,
          last_error: null,
          installed,
          notification: nextNotification(state.notification, projected, false, nowIso),
          plan,
          reconciliation: {
            reconciled_at: nowIso,
            current_install_id: next.install_id,
            previous_install_id: next.previous,
            preserved_versions: preserved,
            duplicate_install_skipped: duplicateSkipped,
            dangling_records: dangling,
          },
        }
        await this.#persist(updated)
        return updated
      } catch (error) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined)
        throw mapUpdateError(error)
      }
    })
  }

  /** Download and install one declared Node layer, reusing an identical layer. */
  async #ensureNodeLayer(
    candidate: AppReleaseCandidate,
    layout: InstallLayout,
  ): Promise<{ identity: NodeLayerIdentity; binary: string } | null> {
    const asset = candidate.node_asset
    if (asset === null) return null
    const identity = nodeLayerIdentity({
      version: asset.version,
      target: candidate.manifest.platform.target,
      sha256: asset.sha256,
    })
    const layer = nodeLayerPath(layout, identity)
    const binary = nodeBinaryPath(layer)
    if (await executablePath(binary)) {
      return { identity, binary }
    }
    await mkdir(layout.node, { recursive: true, mode: 0o700 })
    await mkdir(layout.staging, { recursive: true, mode: 0o700 })
    const staging = join(layout.staging, `node-${randomBytes(6).toString('hex')}`)
    await mkdir(staging, { recursive: true, mode: 0o700 })
    try {
      const archive = join(staging, asset.name)
      try {
        await this.#network.download({
          purpose: 'update',
          url: asset.url,
          destination: archive,
          sha256: asset.sha256,
          size: asset.size,
        })
      } catch (error) {
        throw mapUpdateError(error)
      }
      const tree = join(staging, 'tree')
      await mkdir(tree, { recursive: true, mode: 0o700 })
      await extractTarGz(await readFile(archive), tree)
      const root = await locateTree(tree)
      const extracted = nodeBinaryPath(root)
      if (!await executablePath(extracted)) {
        throw new UpdateError('update.node_incomplete', `Node layer ${asset.name} has no executable at ${extracted}`)
      }
      await rm(layer, { recursive: true, force: true })
      await rename(root, layer)
      await writeFile(join(layer, '.complete'), `${JSON.stringify(identity)}\n`, { mode: 0o600 })
      const installed = nodeBinaryPath(layer)
      if (!await executablePath(installed)) {
        throw new UpdateError('update.node_incomplete', `activated Node layer ${identity.install_id} is incomplete`)
      }
      return { identity, binary: installed }
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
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
      if (pointer.previous_node !== null) {
        const binary = nodeBinaryPath(nodeLayerPath(this.installLayout, pointer.previous_node))
        if (!await executablePath(binary)) {
          throw new UpdateError('update.previous_missing', `previous Node layer is missing: ${pointer.previous_node.install_id}`)
        }
      }
      const next: AppCurrentPointer = {
        ...pointer,
        version: pointer.previous_version ?? pointer.version,
        install_id: pointer.previous,
        node: pointer.previous_node,
        previous: pointer.install_id,
        previous_version: pointer.version,
        previous_node: pointer.node,
        plan_id: null,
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

  /**
   * Acknowledge or dismiss the current update notification so repeated checks
   * for the same release digest do not re-trigger notifications.
   * @param options - target status (`seen` or `dismissed`) and optional id guard.
   */
  async acknowledgeNotification(options: {
    readonly status: 'seen' | 'dismissed'
    readonly id?: string | undefined
  }): Promise<UpdateState> {
    const state = await this.state()
    if (state.notification === null) {
      throw new UpdateError('update.no_notification', 'no update notification is active')
    }
    if (options.id !== undefined && options.id !== state.notification.id) {
      throw new UpdateError('update.notification_mismatch', `notification ${options.id} does not match active notification ${state.notification.id}`)
    }
    const nowIso = new Date().toISOString()
    const updated: UpdateState = {
      ...state,
      notification: {
        ...state.notification,
        status: options.status,
        last_seen_at: nowIso,
        dismissed_at: options.status === 'dismissed' ? nowIso : null,
      },
    }
    await this.#persist(updated)
    return updated
  }

  /**
   * Reconcile persisted update metadata against the active pointer and preserved
   * version directories on disk. Historical version assets are never deleted.
   * @param options - optionally run a release check before reconciling.
   */
  async reconcile(options: {
    readonly check?: boolean | undefined
    readonly channel?: ReleaseChannel | undefined
    readonly force?: boolean | undefined
  } = {}): Promise<UpdateState> {
    if (options.check === true) {
      await this.check({ channel: options.channel, force: options.force })
    }
    await mkdir(this.installLayout.root, { recursive: true, mode: 0o700 })
    return await withLock(join(this.installLayout.root, 'update.lock'), async () => {
      const state = await this.state()
      const pointer = await this.current()
      const preserved = await this.#listPreservedVersions()
      const dedupedInstalled: UpdateState['installed'][number][] = []
      const seenIds = new Set<string>()
      for (const entry of state.installed) {
        if (seenIds.has(entry.install_id)) continue
        seenIds.add(entry.install_id)
        dedupedInstalled.push(entry)
      }
      if (pointer !== null && !seenIds.has(pointer.install_id)) {
        dedupedInstalled.push({
          version: pointer.version,
          install_id: pointer.install_id,
          activated_at: pointer.updated_at,
          source_sha: pointer.source_sha,
        })
      }
      const dangling = dedupedInstalled
        .map(entry => entry.install_id)
        .filter(id => !preserved.includes(id))
      const currentVersion = pointer?.version ?? this.#runningVersion
      const nowIso = new Date().toISOString()
      const updateAvailable = state.latest !== null
        && state.last_error?.code !== 'update.incompatible'
        && compareVersions(state.latest.version, currentVersion) > 0
      const notification = state.notification !== null
        && !updateAvailable
        && state.latest !== null
        && state.notification.id === notificationIdOf(state.latest)
        ? { ...state.notification, status: 'installed' as const, last_seen_at: nowIso }
        : state.notification
      const reconciled: UpdateState = {
        ...state,
        current: { version: currentVersion, install_id: pointer?.install_id ?? null },
        update_available: updateAvailable,
        installed: dedupedInstalled.slice(-20),
        notification,
        reconciliation: {
          reconciled_at: nowIso,
          current_install_id: pointer?.install_id ?? null,
          previous_install_id: pointer?.previous ?? null,
          preserved_versions: preserved,
          duplicate_install_skipped: false,
          dangling_records: dangling,
        },
      }
      await this.#persist(reconciled)
      return reconciled
    })
  }

  /**
   * Start a non-overlapping periodic release check loop.
   *
   * Automatic checks never download or install; they only persist state and
   * invoke `onNotify` once per unseen release notification id.
   * @param options - interval, channel, immediate check flag and callbacks.
   * @returns an idempotent disposer that stops the schedule.
   */
  startSchedule(options: {
    readonly intervalMs?: number | undefined
    readonly channel?: ReleaseChannel | undefined
    readonly runImmediately?: boolean | undefined
    readonly onNotify?: ((state: UpdateState) => void) | undefined
    readonly onError?: ((error: unknown) => void) | undefined
  } = {}): () => void {
    const intervalMs = options.intervalMs ?? this.#checkIntervalMs
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new UpdateError('update.invalid_interval', 'check interval must be a positive finite number')
    }
    let stopped = false
    let inFlight = false
    let lastNotifiedId: string | null = null
    const tick = async (): Promise<void> => {
      if (stopped || inFlight) return
      inFlight = true
      try {
        const state = await this.check({ channel: options.channel, force: true })
        if (!stopped && state.notification !== null && state.notification.status === 'pending' && state.notification.id !== lastNotifiedId) {
          lastNotifiedId = state.notification.id
          options.onNotify?.(state)
        }
      } catch (error) {
        if (!stopped) options.onError?.(error)
      } finally {
        inFlight = false
      }
    }
    if (options.runImmediately === true) void tick()
    const timer = setInterval(() => { void tick() }, intervalMs)
    timer.unref?.()
    return () => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
    }
  }

  /** List preserved version directories under `installLayout.versions`. */
  async #listPreservedVersions(): Promise<string[]> {
    const entries = await readdir(this.installLayout.versions, { withFileTypes: true }).catch(() => [])
    return entries
      .filter(entry => entry.isDirectory() && isSafeVersionId(entry.name))
      .map(entry => entry.name)
      .sort((left, right) => left.localeCompare(right, 'en'))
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

  /** Write the completion marker that the desktop host validates before start. */
  async #markComplete(root: string): Promise<void> {
    const version = await readJson<{ version?: unknown }>(join(root, 'packages', 'marqdo', 'harness', 'package.json'))
    const identity = {
      version: typeof version?.version === 'string' ? version.version : 'unknown',
      installed_at: new Date().toISOString(),
    }
    await writeFile(join(root, '.complete'), `${JSON.stringify(identity)}\n`, { mode: 0o600 })
  }

  /**
   * Run the staged launcher with a private temporary home.
   * @param root - staged application tree.
   * @param version - expected product version in `--version` output.
   * @param nodeBinary - verified managed Node binary, or null for the host Node.
   */
  async #smoke(root: string, version: string, nodeBinary: string | null): Promise<void> {
    const home = join(this.#layout.tmp, `update-smoke-${randomBytes(4).toString('hex')}`)
    await mkdir(home, { recursive: true, mode: 0o700 })
    try {
      const program = nodeBinary ?? process.execPath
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

/** Insert or update one installed version record without creating duplicates. */
function deduplicateInstalled(
  existing: UpdateState['installed'],
  next: UpdateState['installed'][number],
): UpdateState['installed'] {
  const filtered = existing.filter(entry => entry.install_id !== next.install_id)
  return [...filtered, next].slice(-20)
}

/** Map update failures into a stable code and message. */
export function mapUpdateError(error: unknown): UpdateError {
  if (error instanceof UpdateError) return error
  if (error instanceof NetworkError) return new UpdateError(`update.${error.code}`, error.message)
  if (error instanceof GiteaError) return new UpdateError(`update.${error.code}`, error.message)
  if (error instanceof PublicIndexError) return new UpdateError(`update.${error.code}`, error.message)
  return new UpdateError('update.failed', error instanceof Error ? error.message : String(error))
}
