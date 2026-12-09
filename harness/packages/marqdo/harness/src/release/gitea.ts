/**
 * Gitea release transport and application release discovery.
 *
 * Component releases keep their published `RELEASE_INFO.json` contract; the
 * application uses the `mqdh-release.json` contract from
 * `release/manifest.ts`. Both are discovered and downloaded through the single
 * egress client, so the trusted authority, mirror, proxy, redirect and size
 * rules are applied in exactly one place.
 *
 * @module @marqdo/mqdh-harness/release/gitea
 */

import { createHash } from 'node:crypto'
import type { EgressClient } from '../network/client.ts'
import { NetworkError } from '../network/client.ts'
import { DEFAULT_AUTHORITY } from '../network/policy.ts'
import type { ReleaseChannel } from './manifest.ts'
import {
  MANIFEST_ASSET, SIGNATURE_ASSET, applicationAssetNameFor, assetNameFor, channelForVersion, isNewerVersion,
  parseAppReleaseManifest, readAppReleaseManifest, verifyAppReleaseSignature, versionFromTag,
} from './manifest.ts'
import type { AppReleaseManifest, AppReleaseSignature, SignatureStatus } from './manifest.ts'
import {
  fetchPublicSnapshot, isReleaseWithdrawn, PUBLIC_INDEX_ORIGIN, PublicIndexError,
} from './public-index.ts'
import type { SnapshotRelease } from './public-index.ts'

/** Owner of every trusted repository. */
export const AUTHORITY_OWNER = 'cflmy'

/** The application repository this product is published from. */
export const APP_REPOSITORY = 'cflmy/marqdo-app-harness'

/** One Gitea release asset. */
export interface GiteaAsset {
  readonly name: string
  readonly size: number | null
  readonly browser_download_url: string
}

/** One Gitea release; only fields the product consumes are validated. */
export interface GiteaRelease {
  readonly tag_name: string
  readonly prerelease: boolean
  readonly draft: boolean
  readonly target_commitish: string | null
  /** Release notes authored in the trusted Gitea release, truncated. */
  readonly body: string | null
  readonly assets: readonly GiteaAsset[]
}

/** Gitea transport failure. */
export class GiteaError extends Error {
  override name = 'GiteaError'
  readonly code: string
  readonly status: number | null

  constructor(code: string, message: string, status: number | null = null) {
    super(message)
    this.code = code
    this.status = status
  }
}

/** Validate one asset record. */
function parseAsset(raw: unknown): GiteaAsset {
  if (typeof raw !== 'object' || raw === null) throw new GiteaError('invalid_response', 'release asset is not an object')
  const record = raw as Record<string, unknown>
  const name = record.name
  const url = record.browser_download_url
  if (typeof name !== 'string' || typeof url !== 'string') {
    throw new GiteaError('invalid_response', 'release asset has no name or download URL')
  }
  return { name, size: typeof record.size === 'number' ? record.size : null, browser_download_url: url }
}

/** Validate one release record. */
function parseRelease(raw: unknown): GiteaRelease {
  if (typeof raw !== 'object' || raw === null) throw new GiteaError('invalid_response', 'release is not an object')
  const record = raw as Record<string, unknown>
  if (typeof record.tag_name !== 'string') throw new GiteaError('invalid_response', 'release has no tag_name')
  const assets = Array.isArray(record.assets) ? record.assets.map(parseAsset) : []
  const body = typeof record.body === 'string' && record.body.trim() !== ''
    ? record.body.slice(0, 8192)
    : null
  return {
    tag_name: record.tag_name,
    prerelease: record.prerelease === true,
    draft: record.draft === true,
    target_commitish: typeof record.target_commitish === 'string' ? record.target_commitish : null,
    body,
    assets,
  }
}

/** Fetch one text document under the configured policy. */
export async function giteaText(
  network: EgressClient,
  url: string,
  purpose: 'release' | 'update',
  maxBytes = 2 * 1024 * 1024,
): Promise<string> {
  let response
  try {
    response = await network.request({ purpose, url, method: 'GET', maxBytes, timeoutMs: 30_000 })
  } catch (error) {
    if (error instanceof NetworkError) throw new GiteaError(error.code, error.message, error.status)
    throw error
  }
  if (response.status < 200 || response.status >= 300) {
    throw new GiteaError(`http_${response.status}`, `release request failed with HTTP ${response.status}`, response.status)
  }
  return response.body.toString('utf8')
}

/** Fetch and validate a release list. */
export async function giteaReleases(
  network: EgressClient,
  repository: string,
  purpose: 'release' | 'update',
  limit = 20,
): Promise<GiteaRelease[]> {
  const base = network.config.releaseAuthority.replace(/\/$/, '')
  const text = await giteaText(network, `${base}/api/v1/repos/${repository}/releases?limit=${limit}`, purpose)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new GiteaError('invalid_response', 'release list is not valid JSON')
  }
  if (!Array.isArray(parsed)) throw new GiteaError('invalid_response', 'release list is not an array')
  return parsed.map(parseRelease)
}

/** One discovered application release. */
export interface AppReleaseCandidate {
  readonly repository: string
  readonly tag: string
  readonly version: string
  readonly channel: ReleaseChannel
  readonly manifest: AppReleaseManifest
  readonly signature: SignatureStatus
  readonly asset: { readonly name: string; readonly url: string; readonly size: number; readonly sha256: string }
  /** The published Node runtime layer matching `manifest.node_artifact`, or null. */
  readonly node_asset: {
    readonly name: string
    readonly url: string
    readonly size: number
    readonly sha256: string
    readonly version: string
  } | null
  readonly manifest_url: string
  readonly browser_url: string
  /** Release notes from the release body, or null when absent. */
  readonly notes: string | null
}

/** Read a detached signature asset when the release publishes one. */
async function detachedSignature(
  network: EgressClient,
  release: GiteaRelease,
  authority: string,
): Promise<AppReleaseSignature | null> {
  const asset = release.assets.find(candidate => candidate.name === SIGNATURE_ASSET)
  if (asset === undefined) return null
  if (!asset.browser_download_url.startsWith(`${authority}/`)) {
    throw new GiteaError('untrusted_url', `signature asset is outside the trusted authority: ${asset.browser_download_url}`)
  }
  const text = await giteaText(network, asset.browser_download_url, 'update', 64 * 1024)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new GiteaError('invalid_signature', 'signature asset is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) throw new GiteaError('invalid_signature', 'signature asset is not an object')
  const record = parsed as Record<string, unknown>
  if (record.algorithm !== 'ed25519' || typeof record.key_id !== 'string' || typeof record.value !== 'string') {
    throw new GiteaError('invalid_signature', 'signature asset does not contain an Ed25519 signature')
  }
  return { algorithm: 'ed25519', key_id: record.key_id, value: record.value }
}

/** Read the trusted public key from options or `MQDH_RELEASE_PUBLIC_KEY`. */
function trustedPublicKey(configured?: string): string | undefined {
  const fromEnv = process.env.MQDH_RELEASE_PUBLIC_KEY?.trim()
  if (fromEnv) return fromEnv
  return configured?.trim() === '' ? undefined : configured
}

/**
 * Discover the newest application release on one channel.
 *
 * Ordinary public users (`DEFAULT_AUTHORITY`) and callers supplying
 * `publicIndexOrigin` consume the verified public `current.json` + immutable
 * snapshot protocol; custom enterprise/local Gitea authorities keep direct
 * Gitea API discovery.
 * @param network - shared egress client.
 * @param options - channel, optional exact version, repository, public index origin and public key.
 */
export async function discoverAppRelease(
  network: EgressClient,
  options: {
    channel: ReleaseChannel
    version?: string | undefined
    repository?: string | undefined
    publicKeyPem?: string | undefined
    publicIndexOrigin?: string | undefined
    indexMaxAgeMs?: number | undefined
    now?: (() => number) | undefined
  },
): Promise<AppReleaseCandidate> {
  const authority = network.config.releaseAuthority.replace(/\/$/, '')
  if (options.publicIndexOrigin !== undefined || authority === DEFAULT_AUTHORITY) {
    return await discoverAppReleaseFromPublicIndex(network, options)
  }
  const repository = options.repository ?? APP_REPOSITORY
  const releases = (await giteaReleases(network, repository, 'update', 30))
    .filter(release => !release.draft)
    .flatMap((release): { release: GiteaRelease; version: string }[] => {
      const version = versionFromTag(release.tag_name)
      return version === null ? [] : [{ release, version }]
    })
    .filter(entry => entry.version === (options.version ?? entry.version))
    .filter(entry => options.channel === 'beta' || channelForVersion(entry.version) === 'stable')
    .sort((left, right) => isNewerVersion(left.version, right.version) ? -1 : isNewerVersion(right.version, left.version) ? 1 : 0)
  if (releases.length === 0) {
    throw new GiteaError('no_candidate', `no ${options.channel} application release${options.version ? ` ${options.version}` : ''} found`)
  }
  const publicKey = trustedPublicKey(options.publicKeyPem)
  let lastError: GiteaError | null = null
  for (const entry of releases.slice(0, 5)) {
    try {
      return await inspectRelease(network, repository, authority, entry.release, entry.version, publicKey)
    } catch (error) {
      if (error instanceof GiteaError && error.code === 'no_candidate') throw error
      lastError = error instanceof GiteaError ? error : new GiteaError('invalid_release', error instanceof Error ? error.message : String(error))
    }
  }
  throw lastError ?? new GiteaError('no_candidate', 'no usable application release found')
}

/** Check whether a public-index asset download URL belongs to a trusted host. */
function isTrustedPublicDownloadUrl(url: string, publicOrigin: string): boolean {
  if (publicOrigin === PUBLIC_INDEX_ORIGIN) {
    return url.startsWith('https://github.com/cflmy/')
  }
  return url.startsWith(`${publicOrigin}/`) || url.startsWith('https://github.com/cflmy/')
}

/** Discover an application release from the verified public release index (`current.json` + immutable snapshot). */
async function discoverAppReleaseFromPublicIndex(
  network: EgressClient,
  options: {
    channel: ReleaseChannel
    version?: string | undefined
    repository?: string | undefined
    publicKeyPem?: string | undefined
    publicIndexOrigin?: string | undefined
    indexMaxAgeMs?: number | undefined
    now?: (() => number) | undefined
  },
): Promise<AppReleaseCandidate> {
  const origin = (options.publicIndexOrigin ?? PUBLIC_INDEX_ORIGIN).replace(/\/$/, '')
  let snapshot
  try {
    snapshot = (await fetchPublicSnapshot(network, {
      purpose: 'update',
      origin,
      maxAgeMs: options.indexMaxAgeMs,
      now: options.now,
    })).snapshot
  } catch (error) {
    if (error instanceof PublicIndexError) throw new GiteaError(error.code, error.message, error.status)
    throw error
  }
  const matching = snapshot.releases
    .filter(release => release.component_id === 'app-harness'
      && release.distribution_state === 'available'
      && !isReleaseWithdrawn(release, snapshot.withdrawals)
      && isTrustedPublicDownloadUrl(release.release_url, origin)
      && (options.version === undefined || release.version === options.version || release.tag === options.version)
      && (options.channel === 'beta' || channelForVersion(release.version) === 'stable'))
    .sort((left, right) => isNewerVersion(left.version, right.version) ? -1 : isNewerVersion(right.version, left.version) ? 1 : 0)
  if (matching.length === 0) {
    throw new GiteaError('no_candidate', `no ${options.channel} application release${options.version ? ` ${options.version}` : ''} found in public index`)
  }
  const publicKey = trustedPublicKey(options.publicKeyPem)
  let lastError: GiteaError | null = null
  for (const release of matching.slice(0, 5)) {
    try {
      return await inspectPublicSnapshotRelease(network, origin, release, publicKey)
    } catch (error) {
      if (error instanceof GiteaError && error.code === 'no_candidate') throw error
      lastError = error instanceof GiteaError ? error : new GiteaError('invalid_release', error instanceof Error ? error.message : String(error))
    }
  }
  throw lastError ?? new GiteaError('no_candidate', 'no usable application release found in public index')
}

/** Verify one `app-harness` snapshot release record, its manifest, optional signature and archive asset. */
async function inspectPublicSnapshotRelease(
  network: EgressClient,
  origin: string,
  release: SnapshotRelease,
  publicKeyPem: string | undefined,
): Promise<AppReleaseCandidate> {
  const manifestAsset = release.assets.find(asset => asset.name === MANIFEST_ASSET)
  if (manifestAsset === undefined) {
    throw new GiteaError('no_candidate', `public release ${release.tag} has no ${MANIFEST_ASSET}`)
  }
  if (!isTrustedPublicDownloadUrl(manifestAsset.download_url, origin)) {
    throw new GiteaError('untrusted_url', `manifest asset is outside trusted public hosts: ${manifestAsset.download_url}`)
  }
  const manifestText = await giteaText(network, manifestAsset.download_url, 'update', 1024 * 1024)
  const manifestActualSha = createHash('sha256').update(manifestText, 'utf8').digest('hex')
  if (manifestActualSha !== manifestAsset.sha256.toLowerCase()) {
    throw new GiteaError('digest_mismatch', `${MANIFEST_ASSET} SHA-256 mismatch against public snapshot`)
  }
  const manifest = readAppReleaseManifest(manifestText)
  if (manifest.app.version !== release.version) {
    throw new GiteaError('version_mismatch', `manifest version ${manifest.app.version} does not match snapshot release ${release.version}`)
  }
  if (channelForVersion(release.version) !== manifest.channel) {
    throw new GiteaError('channel_mismatch', `manifest channel ${manifest.channel} does not match version ${release.version}`)
  }
  let detached: AppReleaseSignature | null = null
  const sigAsset = release.assets.find(asset => asset.name === SIGNATURE_ASSET)
  if (sigAsset !== undefined) {
    if (!isTrustedPublicDownloadUrl(sigAsset.download_url, origin)) {
      throw new GiteaError('untrusted_url', `signature asset is outside trusted public hosts: ${sigAsset.download_url}`)
    }
    const sigText = await giteaText(network, sigAsset.download_url, 'update', 64 * 1024)
    const sigActualSha = createHash('sha256').update(sigText, 'utf8').digest('hex')
    if (sigActualSha !== sigAsset.sha256.toLowerCase()) {
      throw new GiteaError('digest_mismatch', `${SIGNATURE_ASSET} SHA-256 mismatch against public snapshot`)
    }
    let parsedSig: unknown
    try {
      parsedSig = JSON.parse(sigText)
    } catch {
      throw new GiteaError('invalid_signature', 'signature asset is not valid JSON')
    }
    if (typeof parsedSig !== 'object' || parsedSig === null) {
      throw new GiteaError('invalid_signature', 'signature asset is not an object')
    }
    const record = parsedSig as Record<string, unknown>
    if (record.algorithm !== 'ed25519' || typeof record.key_id !== 'string' || typeof record.value !== 'string') {
      throw new GiteaError('invalid_signature', 'signature asset does not contain an Ed25519 signature')
    }
    detached = { algorithm: 'ed25519', key_id: record.key_id, value: record.value }
  }
  const signature = verifyAppReleaseSignature(manifest, publicKeyPem, detached)
  const expectedSha = manifest.asset.sha256.toLowerCase()
  const archive = release.assets.find(asset => asset.name === manifest.asset.name)
    ?? release.assets.find(asset => (
      asset.sha256.toLowerCase() === expectedSha
      && asset.target === manifest.asset.target
      && (asset.kind === 'archive' || asset.kind === 'runtime-dependency')
    ))
  if (archive === undefined) {
    throw new GiteaError('no_candidate', `public release ${release.tag} has no asset matching ${manifest.asset.name}`)
  }
  if (!isTrustedPublicDownloadUrl(archive.download_url, origin)) {
    throw new GiteaError('untrusted_url', `archive asset is outside trusted public hosts: ${archive.download_url}`)
  }
  if (archive.sha256.toLowerCase() !== expectedSha) {
    throw new GiteaError('digest_mismatch', `snapshot asset SHA-256 does not match manifest for ${archive.name}`)
  }
  if (archive.size !== manifest.asset.size) {
    throw new GiteaError('size_mismatch', `asset size ${archive.size} does not match manifest ${manifest.asset.size}`)
  }
  let nodeAsset: AppReleaseCandidate['node_asset'] = null
  if (manifest.node_artifact !== undefined) {
    const declared = manifest.node_artifact
    const node = release.assets.find(asset => asset.name === declared.name)
    if (node === undefined) {
      throw new GiteaError('no_candidate', `public release ${release.tag} has no Node layer ${declared.name}`)
    }
    if (node.kind !== 'runtime-dependency') {
      throw new GiteaError('no_candidate', `public release ${release.tag} lists ${declared.name} as ${node.kind}, not a runtime dependency`)
    }
    if (!isTrustedPublicDownloadUrl(node.download_url, origin)) {
      throw new GiteaError('untrusted_url', `Node layer is outside trusted public hosts: ${node.download_url}`)
    }
    if (node.sha256.toLowerCase() !== declared.sha256 || node.size !== declared.size) {
      throw new GiteaError('digest_mismatch', `public snapshot Node layer does not match manifest for ${declared.name}`)
    }
    nodeAsset = {
      name: declared.name,
      url: node.download_url,
      size: declared.size,
      sha256: declared.sha256,
      version: declared.version,
    }
  }
  return {
    repository: 'cflmy/marqdo-app',
    tag: release.tag,
    version: release.version,
    channel: manifest.channel,
    manifest,
    signature,
    asset: {
      name: archive.name,
      url: archive.download_url,
      size: manifest.asset.size,
      sha256: expectedSha,
    },
    node_asset: nodeAsset,
    manifest_url: manifestAsset.download_url,
    browser_url: release.release_url,
    notes: null,
  }
}

/** Read and verify one release's manifest and asset. */
async function inspectRelease(
  network: EgressClient,
  repository: string,
  authority: string,
  release: GiteaRelease,
  version: string,
  publicKeyPem: string | undefined,
): Promise<AppReleaseCandidate> {
  const manifestAsset = release.assets.find(asset => asset.name === MANIFEST_ASSET)
  if (manifestAsset === undefined) throw new GiteaError('no_candidate', `release ${release.tag_name} has no ${MANIFEST_ASSET}`)
  if (!manifestAsset.browser_download_url.startsWith(`${authority}/`)) {
    throw new GiteaError('untrusted_url', `manifest asset is outside the trusted authority: ${manifestAsset.browser_download_url}`)
  }
  const manifest = readAppReleaseManifest(await giteaText(network, manifestAsset.browser_download_url, 'update', 1024 * 1024))
  if (manifest.app.version !== version) {
    throw new GiteaError('version_mismatch', `manifest version ${manifest.app.version} does not match tag ${release.tag_name}`)
  }
  if (channelForVersion(version) !== manifest.channel) {
    throw new GiteaError('channel_mismatch', `manifest channel ${manifest.channel} does not match version ${version}`)
  }
  const detached = await detachedSignature(network, release, authority)
  const signature = verifyAppReleaseSignature(manifest, publicKeyPem, detached)
  const archive = release.assets.find(asset => asset.name === manifest.asset.name)
  if (archive === undefined) {
    throw new GiteaError('no_candidate', `release ${release.tag_name} has no asset ${manifest.asset.name}`)
  }
  if (!archive.browser_download_url.startsWith(`${authority}/`)) {
    throw new GiteaError('untrusted_url', `archive asset is outside the trusted authority: ${archive.browser_download_url}`)
  }
  if (archive.size !== null && archive.size !== manifest.asset.size) {
    throw new GiteaError('size_mismatch', `asset size ${archive.size} does not match manifest ${manifest.asset.size}`)
  }
  if (manifest.asset.name !== assetNameFor(version, manifest.platform.target)
    && manifest.asset.name !== applicationAssetNameFor(
      version,
      manifest.platform.target,
      manifest.asset.sha256,
      /\.(tar\.(?:gz|xz|zst))$/.exec(manifest.asset.name)?.[1] ?? 'tar.gz',
    )) {
    throw new GiteaError('asset_name_mismatch', 'manifest asset name does not match its version/target/digest')
  }
  let nodeAsset: AppReleaseCandidate['node_asset'] = null
  if (manifest.node_artifact !== undefined) {
    const declared = manifest.node_artifact
    const node = release.assets.find(asset => asset.name === declared.name)
    if (node === undefined) {
      throw new GiteaError('no_candidate', `release ${release.tag_name} has no Node layer ${declared.name}`)
    }
    if (!node.browser_download_url.startsWith(`${authority}/`)) {
      throw new GiteaError('untrusted_url', `Node layer is outside the trusted authority: ${node.browser_download_url}`)
    }
    if (node.size !== null && node.size !== declared.size) {
      throw new GiteaError('size_mismatch', `Node layer size ${node.size} does not match manifest ${declared.size}`)
    }
    nodeAsset = {
      name: declared.name,
      url: node.browser_download_url,
      size: declared.size,
      sha256: declared.sha256,
      version: declared.version,
    }
  }
  return {
    repository,
    tag: release.tag_name,
    version,
    channel: manifest.channel,
    manifest,
    signature,
    asset: {
      name: manifest.asset.name,
      url: archive.browser_download_url,
      size: manifest.asset.size,
      sha256: manifest.asset.sha256,
    },
    node_asset: nodeAsset,
    manifest_url: manifestAsset.browser_download_url,
    browser_url: `${authority}/${repository}/releases/tag/${release.tag_name}`,
    notes: release.body,
  }
}

/** Re-export the manifest parser for callers that only import this module. */
export { parseAppReleaseManifest }
