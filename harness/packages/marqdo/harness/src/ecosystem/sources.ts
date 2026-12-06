/**
 * Trusted component-release discovery for the Marqdo ecosystem.
 *
 * The application never accepts a URL, argv or install path from a model. A
 * component is named by its trusted catalog id; this module maps it to the
 * authoritative Gitea repository, discovers an immutable release tag and
 * verifies the asset name, platform, size and SHA-256 before anything is
 * written. All transport goes through the shared {@link EgressClient}.
 *
 * @module @marqdo/mqdh-harness/ecosystem/sources
 */

import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { EgressClient } from '../network/client.ts'
import { NetworkError } from '../network/client.ts'
import { DEFAULT_AUTHORITY } from '../network/policy.ts'
import { targetTriple } from '../platform/detect.ts'
import { AUTHORITY_OWNER, giteaReleases, giteaText } from '../release/gitea.ts'
import {
  fetchPublicSnapshot, isReleaseWithdrawn, PUBLIC_INDEX_ORIGIN, PUBLIC_INDEX_POINTER, PublicIndexError,
} from '../release/public-index.ts'
import type { SnapshotAsset, SnapshotRelease } from '../release/public-index.ts'

export { PUBLIC_INDEX_ORIGIN, PUBLIC_INDEX_POINTER }

/** Component ids the ecosystem manager can install from a release. */
export type ReleasedComponent = 'cli' | 'knowledge' | 'view' | 'lint' | 'prove'

/** Trusted repository identity for one component. */
export interface ComponentSource {
  readonly id: ReleasedComponent
  readonly repo: string
  /** Expected `tool.json` command for CLI Tool components. */
  readonly toolCommand?: string
}

/** Built-in trusted source table; adding a component is a code change, not user input. */
export const COMPONENT_SOURCES: Readonly<Record<ReleasedComponent, ComponentSource>> = {
  cli: { id: 'cli', repo: 'marqdo-cli' },
  knowledge: { id: 'knowledge', repo: 'marqdo-knowledge', toolCommand: 'knowledge' },
  view: { id: 'view', repo: 'marqdo-view', toolCommand: 'view' },
  lint: { id: 'lint', repo: 'marqdo-lint', toolCommand: 'lint' },
  prove: { id: 'prove', repo: 'marqdo-prove', toolCommand: 'prove' },
}

/** Companion standalone Stdlib Bundle candidate attached to a standalone CLI release. */
export interface StdBundleCandidate {
  readonly version: string
  readonly tag: string
  readonly assetName: string
  readonly assetUrl: string
  readonly assetSize: number | null
  readonly assetSha256: string
}

/** One verified release candidate (metadata only; the asset is not downloaded yet). */
export interface ReleaseCandidate {
  readonly component: ReleasedComponent
  readonly repo: string
  readonly tag: string
  readonly sourceSha: string | null
  readonly assetName: string
  readonly assetUrl: string
  readonly assetSize: number | null
  readonly assetSha256: string
  readonly platform: string
  /** Whether the release is a prerelease. */
  readonly prerelease: boolean
  readonly browserUrl: string
  readonly ci: { pipeline: string | null; url: string | null } | null
  readonly dependencies: readonly { id: string; sourceSha: string }[]
  /** Companion Stdlib Bundle for standalone CLI releases (`RELEASE_INFO.json` `stdlib: null`). */
  readonly bundle?: StdBundleCandidate | null | undefined
}

/** Discovery/download failure with a stable code. */
export class ReleaseError extends Error {
  override name = 'ReleaseError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Parse a tag into comparable numeric parts (stable > rc > beta > alpha). */
function versionKey(tag: string): number[] {
  const match = /(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?/.exec(tag)
  if (!match) return [-1]
  const stage = match[4] === undefined ? 3 : match[4] === 'rc' ? 2 : match[4] === 'beta' ? 1 : 0
  return [Number(match[1]), Number(match[2]), Number(match[3]), stage, match[5] === undefined ? 0 : Number(match[5])]
}

/** Compare two release tags descending. */
function compareTags(left: string, right: string): number {
  const a = versionKey(left)
  const b = versionKey(right)
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const diff = (b[index] ?? 0) - (a[index] ?? 0)
    if (diff !== 0) return diff
  }
  return right.localeCompare(left, 'en')
}

/** Derive the expected asset name. */
function assetNameFor(component: ReleasedComponent, tag: string, platform: string): string {
  const version = tag.replace(/^(?:[a-z-]+-)?v/, '')
  const ext = component === 'cli' && platform.includes('windows') ? 'zip' : 'tar.gz'
  return `marqdo${component === 'cli' ? '' : `-${component}`}-${version}-${platform}.${ext}`
}

/** Resolve one component from the verified public snapshot. */
async function discoverFromPublicSnapshot(
  component: ReleasedComponent,
  options: {
    network: EgressClient
    version?: string | undefined
    platform: string
    channel?: 'stable' | 'beta' | undefined
  },
): Promise<ReleaseCandidate> {
  let snapshot
  try {
    snapshot = (await fetchPublicSnapshot(options.network, { purpose: 'release' })).snapshot
  } catch (error) {
    if (error instanceof PublicIndexError) throw new ReleaseError(error.code, error.message)
    throw error
  }
  const matching = snapshot.releases
    .filter(release => release.component_id === component
      && release.distribution_state === 'available'
      && !isReleaseWithdrawn(release, snapshot.withdrawals)
      && release.release_url.startsWith('https://github.com/cflmy/')
      && (options.channel !== 'stable' || release.channel === 'stable'))
    .sort((left, right) => compareTags(left.version, right.version))
  const selectAsset = (release: SnapshotRelease): SnapshotAsset | undefined => release.assets.find(asset => (
    asset.target === options.platform
    && asset.kind === 'archive'
    && asset.platform_status === 'supported'
    && asset.download_url.startsWith('https://github.com/cflmy/')
    && (asset.name === assetNameFor(component, release.tag, options.platform)
      || asset.name.endsWith(`-${options.platform}.tar.gz`)
      || asset.name.endsWith(`-${options.platform}.zip`))
  ))
  const selected = options.version
    ? matching.find(release => release.version === options.version
      || release.tag === options.version
      || release.tag === `v${options.version}`
      || release.tag === `${component}-v${options.version}`
      || release.source_sha === options.version)
    : matching.find(release => selectAsset(release) !== undefined)
  if (!selected) {
    throw new ReleaseError('no_candidate', `no public release for ${component}${options.version ? ` ${options.version}` : ''} on ${options.platform}`)
  }
  const asset = selectAsset(selected)
  if (!asset) {
    throw new ReleaseError('no_asset', `release ${selected.tag} has no archive for ${options.platform}`)
  }
  let bundle: StdBundleCandidate | null = null
  if (component === 'cli') {
    const stdReleases = snapshot.releases
      .filter(release => release.component_id === 'std'
        && release.distribution_state === 'available'
        && release.release_url.startsWith('https://github.com/cflmy/'))
      .sort((left, right) => compareTags(left.version, right.version))
    const stdRelease = stdReleases.find(release => release.version === selected.version) ?? stdReleases[0]
    const stdAsset = stdRelease?.assets.find(item => (
      item.target === 'source'
      && item.kind === 'archive'
      && item.name.endsWith('.tar.gz')
      && item.download_url.startsWith('https://github.com/cflmy/')
    ))
    if (stdRelease && stdAsset) {
      bundle = {
        version: stdRelease.version,
        tag: stdRelease.tag,
        assetName: stdAsset.name,
        assetUrl: stdAsset.download_url,
        assetSize: stdAsset.size,
        assetSha256: stdAsset.sha256.toLowerCase(),
      }
    }
  }
  const repoMatch = /^https:\/\/github\.com\/cflmy\/([^/]+)\//.exec(selected.release_url)
  return {
    component,
    repo: repoMatch?.[1] ?? COMPONENT_SOURCES[component].repo,
    tag: selected.tag,
    sourceSha: selected.source_sha,
    assetName: asset.name,
    assetUrl: asset.download_url,
    assetSize: asset.size,
    assetSha256: asset.sha256.toLowerCase(),
    platform: options.platform,
    prerelease: selected.channel !== 'stable',
    browserUrl: selected.release_url,
    ci: null,
    dependencies: [],
    bundle,
  }
}

/** Parse a `.sha256` sidecar (`<hex>  <name>`). */
function parseShaSidecar(text: string): string | null {
  return /([0-9a-fA-F]{64})/.exec(text)?.[1]?.toLowerCase() ?? null
}

/** Fetch release text through the shared client, mapping transport failures. */
async function releaseText(network: EgressClient, url: string): Promise<string> {
  try {
    return await giteaText(network, url, 'release')
  } catch (error) {
    if (error instanceof NetworkError) throw new ReleaseError(error.code, error.message)
    throw error
  }
}

/**
 * Discover the newest trusted candidate for one component.
 * @param component - trusted component id.
 * @param options - egress client, exact version preference and platform.
 */
export async function discoverRelease(
  component: ReleasedComponent,
  options: {
    network: EgressClient
    version?: string | undefined
    platform?: string | undefined
    /** `stable` excludes prerelease tags; `beta` admits them. */
    channel?: 'stable' | 'beta' | undefined
  },
): Promise<ReleaseCandidate> {
  const source = COMPONENT_SOURCES[component]
  if (!source) throw new ReleaseError('unknown_component', `component is not installable from a release: ${component}`)
  const platform = options.platform ?? targetTriple()
  const authority = options.network.config.releaseAuthority.replace(/\/$/, '')
  if (authority === DEFAULT_AUTHORITY) {
    return await discoverFromPublicSnapshot(component, {
      network: options.network,
      version: options.version,
      platform,
      channel: options.channel,
    })
  }
  const releases = (await giteaReleases(options.network, `${AUTHORITY_OWNER}/${source.repo}`, 'release'))
    .filter(release => !release.draft && (options.channel !== 'stable' || !release.prerelease))
    .sort((left, right) => compareTags(left.tag_name, right.tag_name))
  const selected = options.version
    ? releases.find(release => release.tag_name === options.version
      || release.tag_name === `v${options.version}`
      || release.target_commitish === options.version)
    : releases.find(release => release.assets.some(asset => asset.name === assetNameFor(component, release.tag_name, platform)))
  if (!selected) {
    throw new ReleaseError('no_candidate', `no trusted release for ${component}${options.version ? ` ${options.version}` : ''}`)
  }
  const expected = assetNameFor(component, selected.tag_name, platform)
  const asset = selected.assets.find(candidate => candidate.name === expected)
  if (!asset) throw new ReleaseError('no_asset', `release ${selected.tag_name} has no asset ${expected} for ${platform}`)
  if (!asset.browser_download_url.startsWith(`${authority}/`)) {
    throw new ReleaseError('untrusted_url', `asset URL is outside the trusted authority: ${asset.browser_download_url}`)
  }
  let assetSha256: string | null = null
  let sourceSha: string | null = null
  let ci: ReleaseCandidate['ci'] = null
  const dependencies: { id: string; sourceSha: string }[] = []
  const evidence = selected.assets.find(candidate => candidate.name === 'release-evidence.json')
  if (evidence) {
    let record: Record<string, unknown>
    try {
      record = JSON.parse(await releaseText(options.network, evidence.browser_download_url)) as Record<string, unknown>
    } catch {
      throw new ReleaseError('invalid_evidence', `release ${selected.tag_name} has unreadable release-evidence.json`)
    }
    if (typeof record.source_sha === 'string') sourceSha = record.source_sha
    const assets = Array.isArray(record.assets) ? record.assets : []
    for (const item of assets) {
      if (typeof item !== 'object' || item === null) continue
      const entry = item as Record<string, unknown>
      if (entry.name === expected && typeof entry.sha256 === 'string') assetSha256 = entry.sha256.toLowerCase()
    }
    const ciRecord = typeof record.ci === 'object' && record.ci !== null ? record.ci as Record<string, unknown> : undefined
    if (ciRecord) {
      ci = {
        pipeline: typeof ciRecord.pipeline_number === 'number' ? String(ciRecord.pipeline_number) : null,
        url: typeof ciRecord.url === 'string' ? ciRecord.url : null,
      }
    }
    const deps = Array.isArray(record.dependencies) ? record.dependencies : []
    for (const item of deps) {
      if (typeof item !== 'object' || item === null) continue
      const entry = item as Record<string, unknown>
      if (typeof entry.id === 'string' && typeof entry.source_sha === 'string') {
        dependencies.push({ id: entry.id, sourceSha: entry.source_sha })
      }
    }
  }
  if (!assetSha256) {
    const sidecar = selected.assets.find(candidate => candidate.name === `${expected}.sha256`)
    if (sidecar) assetSha256 = parseShaSidecar(await releaseText(options.network, sidecar.browser_download_url))
  }
  if (!assetSha256) throw new ReleaseError('no_digest', `release ${selected.tag_name} has no verifiable SHA-256 for ${expected}`)
  return {
    component,
    repo: source.repo,
    tag: selected.tag_name,
    sourceSha,
    assetName: expected,
    assetUrl: asset.browser_download_url,
    assetSize: asset.size,
    assetSha256,
    platform,
    prerelease: selected.prerelease,
    browserUrl: `${authority}/${AUTHORITY_OWNER}/${source.repo}/releases/tag/${selected.tag_name}`,
    ci,
    dependencies,
  }
}

/** Download result with the identity computed from the received bytes. */
export interface DownloadResult {
  readonly path: string
  readonly size: number
  readonly sha256: string
}

/** Head-start given to primary GitHub before hedging with the byte-identical Gitee mirror. */
const GITHUB_HEDGE_DELAY_MS = 2_500

/**
 * Derive the official byte-identical Gitee mirror URL for an official GitHub
 * release asset under `https://github.com/cflmy/<repo>/releases/download/...`.
 */
export function giteeMirrorUrl(githubUrl: string): string | null {
  const match = /^https:\/\/github\.com\/cflmy\/([a-z0-9-]+)\/releases\/download\/(.+)$/.exec(githubUrl)
  if (!match) return null
  return `https://gitee.com/cflmy/${match[1]}/releases/download/${match[2]}`
}

/** Whether a network failure is a transport/availability failure eligible for Gitee mirror fallback. */
function isMirrorFallbackError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false
  if (!(error instanceof NetworkError)) return false
  if (error.code === 'digest_mismatch' || error.code === 'too_large' || error.code === 'offline_denied'
    || error.code === 'host_denied' || error.code === 'scheme_denied' || error.code === 'private_address_denied'
    || error.code === 'metadata_address_denied' || error.code === 'aborted') {
    return false
  }
  return error.retryable
    || error.code === 'connection_reset'
    || error.code === 'timeout'
    || error.code === 'dns_failed'
    || error.code === 'connect_refused'
    || error.code === 'transport_failed'
    || error.code === 'tls_error'
    || error.code === 'proxy_tunnel_rejected'
    || error.code === 'http_429'
    || error.code.startsWith('http_5')
}

/** Map a NetworkError into a ReleaseError while preserving non-network errors. */
function toReleaseError(error: unknown): unknown {
  return error instanceof NetworkError ? new ReleaseError(error.code, error.message) : error
}

/**
 * Download one verified URL with hedged Gitee byte-mirror fallback.
 *
 * Primary GitHub is tried first with a short head-start. If GitHub fails with a
 * transport/availability error (e.g. ECONNRESET in direct Mainland China) or has
 * not completed within the hedge window (e.g. slow/stalled CDN trickle), the
 * official byte-identical Gitee mirror is launched in parallel. Whichever stream
 * completes and passes exact SHA-256 and byte-size verification first wins,
 * aborting the slower attempt. Integrity mismatches and policy denials fail closed.
 */
async function downloadWithGiteeFallback(options: {
  readonly url: string
  readonly destination: string
  readonly sha256: string
  readonly size: number | null
  readonly network: EgressClient
  readonly onProgress?: ((progress: { received: number; total: number | null }) => void) | undefined
  readonly signal?: AbortSignal | undefined
  readonly hedgeDelayMs?: number | undefined
}): Promise<DownloadResult> {
  const fallback = options.network.config.offline ? null : giteeMirrorUrl(options.url)
  if (fallback === null) {
    try {
      const result = await options.network.download({
        purpose: 'release',
        url: options.url,
        destination: options.destination,
        sha256: options.sha256,
        ...(options.size === null ? {} : { size: options.size }),
        ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
      return { path: result.path, size: result.size, sha256: result.sha256 }
    } catch (error) {
      throw toReleaseError(error)
    }
  }

  const destDir = dirname(options.destination)
  await mkdir(destDir, { recursive: true, mode: 0o700 })
  const nonce = randomBytes(6).toString('hex')
  const primaryTmp = join(destDir, `.${nonce}-primary.dl`)
  const mirrorTmp = join(destDir, `.${nonce}-mirror.dl`)
  const primaryCtrl = new AbortController()
  const mirrorCtrl = new AbortController()
  const onOuterAbort = (): void => {
    primaryCtrl.abort()
    mirrorCtrl.abort()
  }
  if (options.signal?.aborted) {
    onOuterAbort()
  } else {
    options.signal?.addEventListener('abort', onOuterAbort, { once: true })
  }

  let maxReported = 0
  const reportProgress = options.onProgress === undefined
    ? undefined
    : (progress: { received: number; total: number | null }): void => {
        if (progress.received >= maxReported) {
          maxReported = progress.received
          options.onProgress?.(progress)
        }
      }

  const pendingAttempts: Promise<unknown>[] = []
  let settled = false
  let primaryFailed = false
  let primaryError: unknown = null
  let mirrorStarted = false
  let mirrorFailed = false
  let mirrorError: unknown = null
  let hedgeTimer: ReturnType<typeof setTimeout> | null = null

  const clearHedge = (): void => {
    if (hedgeTimer !== null) {
      clearTimeout(hedgeTimer)
      hedgeTimer = null
    }
  }

  try {
    const winner = await new Promise<DownloadResult>((resolve, reject) => {
      const finishSuccess = (result: { path: string; size: number; sha256: string }, loser: AbortController): void => {
        if (settled) return
        settled = true
        clearHedge()
        loser.abort()
        void rename(result.path, options.destination).then(
          () => resolve({ path: options.destination, size: result.size, sha256: result.sha256 }),
          (renameErr: unknown) => reject(renameErr),
        )
      }

      const failSettled = (error: unknown): void => {
        if (settled) return
        settled = true
        clearHedge()
        primaryCtrl.abort()
        mirrorCtrl.abort()
        reject(toReleaseError(error))
      }

      const launchMirror = (): void => {
        if (mirrorStarted || settled || options.signal?.aborted) return
        mirrorStarted = true
        const attempt = options.network.download({
          purpose: 'release',
          url: fallback,
          destination: mirrorTmp,
          sha256: options.sha256,
          ...(options.size === null ? {} : { size: options.size }),
          signal: mirrorCtrl.signal,
          ...(reportProgress === undefined ? {} : { onProgress: reportProgress }),
        }).then(
          (result) => finishSuccess(result, primaryCtrl),
          (error: unknown) => {
            mirrorFailed = true
            mirrorError = error
            if (settled) return
            if (primaryFailed) {
              failSettled(primaryError ?? error)
            }
          },
        )
        pendingAttempts.push(attempt)
      }

      const primaryAttempt = options.network.download({
        purpose: 'release',
        url: options.url,
        destination: primaryTmp,
        sha256: options.sha256,
        ...(options.size === null ? {} : { size: options.size }),
        signal: primaryCtrl.signal,
        ...(reportProgress === undefined ? {} : { onProgress: reportProgress }),
      }).then(
        (result) => finishSuccess(result, mirrorCtrl),
        (error: unknown) => {
          primaryFailed = true
          primaryError = error
          clearHedge()
          if (settled) return
          if (!isMirrorFallbackError(error, options.signal)) {
            failSettled(error)
            return
          }
          if (mirrorStarted) {
            if (mirrorFailed) failSettled(mirrorError ?? error)
          } else {
            launchMirror()
          }
        },
      )
      pendingAttempts.push(primaryAttempt)

      const delay = options.hedgeDelayMs ?? GITHUB_HEDGE_DELAY_MS
      hedgeTimer = setTimeout(launchMirror, delay)
    })
    return winner
  } finally {
    clearHedge()
    options.signal?.removeEventListener('abort', onOuterAbort)
    await Promise.allSettled(pendingAttempts)
    await rm(primaryTmp, { force: true }).catch(() => undefined)
    await rm(mirrorTmp, { force: true }).catch(() => undefined)
  }
}

/**
 * Download one verified component asset.
 * @param candidate - discovered candidate.
 * @param destination - private destination path.
 * @param network - shared egress client.
 * @param onProgress - real byte progress emitted by the client.
 */
export async function downloadAsset(
  candidate: ReleaseCandidate,
  destination: string,
  network: EgressClient,
  onProgress?: (progress: { received: number; total: number | null }) => void,
  signal?: AbortSignal,
): Promise<DownloadResult> {
  const authority = network.config.releaseAuthority.replace(/\/$/, '')
  const trustedPublic = authority === DEFAULT_AUTHORITY && candidate.assetUrl.startsWith('https://github.com/cflmy/')
  if (!trustedPublic && !candidate.assetUrl.startsWith(`${authority}/`)) {
    throw new ReleaseError('untrusted_url', `refusing to download outside the authority: ${candidate.assetUrl}`)
  }
  return await downloadWithGiteeFallback({
    url: candidate.assetUrl,
    destination,
    sha256: candidate.assetSha256,
    size: candidate.assetSize,
    network,
    onProgress,
    signal,
  })
}

/** Download one verified standalone Stdlib Bundle archive. */
export async function downloadBundle(
  bundle: StdBundleCandidate,
  destination: string,
  network: EgressClient,
  signal?: AbortSignal,
): Promise<DownloadResult> {
  if (!bundle.assetUrl.startsWith('https://github.com/cflmy/')) {
    throw new ReleaseError('untrusted_url', `refusing to download Std Bundle outside official GitHub releases: ${bundle.assetUrl}`)
  }
  return await downloadWithGiteeFallback({
    url: bundle.assetUrl,
    destination,
    sha256: bundle.assetSha256,
    size: bundle.assetSize,
    network,
    signal,
  })
}
