/**
 * The application release manifest (`mqdh-release.json`).
 *
 * This is the only description of one published MQDH artifact: version, source
 * SHA, platform target, asset size/digest, runtime and protocol compatibility,
 * update channel and an optional detached Ed25519 signature. Bootstrap,
 * distribution updates and `doctor` read the same schema; there is no second
 * version table.
 *
 * @module @marqdo/mqdh-harness/release/manifest
 */

import { createHash, createPublicKey, sign as signBytes, verify as verifySignature } from 'node:crypto'

/** Manifest schema id. */
export const APP_RELEASE_SCHEMA = 'marqdo.mqdh.release'

/** Manifest schema revision. */
export const APP_RELEASE_SCHEMA_VERSION = 1

/** Manifest asset basename. */
export const MANIFEST_ASSET = 'mqdh-release.json'

/** Signature asset basename. */
export const SIGNATURE_ASSET = 'mqdh-release.json.sig'

/** Update channels published by this release line. */
export const RELEASE_CHANNELS = ['stable', 'beta'] as const

/** One update channel. */
export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number]

/** One platform artifact. */
export interface AppReleaseAsset {
  readonly name: string
  readonly size: number
  readonly sha256: string
  readonly target: string
}

/** Runtime/protocol compatibility declared by the artifact. */
export interface AppReleaseCompatibility {
  /** Supported Marqdo CLI range, e.g. `>=3.0.0-rc.6 <4.0.0`. */
  readonly cli: string
  /** Supported adjacent Bundle range. */
  readonly bundle: string
  /** Protocol revisions implemented by the application. */
  readonly protocols: { readonly analysis: 'marqdo.analysis'; readonly observation: 'marqdo.observation' }
  /** Supported Node range for the bundled runtime. */
  readonly node: string
}

/**
 * The independently published Node runtime layer for one platform.
 *
 * The application archive and the Node layer are different artifacts with
 * different lifecycles: an application update reuses a cached Node layer when
 * its identity is unchanged, and a Node security update publishes a new layer
 * without rebuilding the desktop host. The Node layer name carries its version,
 * target and digest so a changed rebuild cannot reuse an immutable asset.
 */
export interface AppReleaseNodeArtifact {
  readonly role: 'node'
  readonly version: string
  readonly name: string
  readonly size: number
  readonly sha256: string
  readonly target: string
}

/** Detached signature over the canonical manifest without this member. */
export interface AppReleaseSignature {
  readonly algorithm: 'ed25519'
  readonly key_id: string
  /** Base64 signature bytes. */
  readonly value: string
}

/** The validated release manifest. */
export interface AppReleaseManifest {
  readonly schema: typeof APP_RELEASE_SCHEMA
  readonly schema_version: typeof APP_RELEASE_SCHEMA_VERSION
  readonly app: {
    readonly name: 'marqdo-harness'
    readonly command: 'mqdh'
    readonly version: string
    readonly source_sha: string
    readonly dsh_upstream_sha: string
    readonly node: string
  }
  readonly platform: {
    readonly target: string
    readonly os: string
    readonly arch: string
    readonly min_glibc: string | null
    readonly minimum_os: string | null
  }
  readonly channel: ReleaseChannel
  /** The application artifact. The host installer is a separate release asset. */
  readonly asset: AppReleaseAsset
  /** The Node runtime layer this application was verified against, when published. */
  readonly node_artifact?: AppReleaseNodeArtifact
  readonly compatibility: AppReleaseCompatibility
  readonly known_limits: readonly string[]
  readonly published_at: string
  readonly signature?: AppReleaseSignature
}

/** Manifest validation/verification failure. */
export class ReleaseManifestError extends Error {
  override name = 'ReleaseManifestError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Parsed signature verification result. */
export type SignatureStatus =
  | { readonly status: 'verified'; readonly key_id: string }
  | { readonly status: 'unsigned' }

/** Narrow helper for a JSON object. */
function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ReleaseManifestError('invalid_manifest', `${label} must be an object`)
  }
  return value as Record<string, unknown>
}

/** Required string field. */
function stringField(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ReleaseManifestError('invalid_manifest', `${label}.${key} must be a non-empty string`)
  }
  return value
}

/** Optional string field. */
function optionalString(record: Record<string, unknown>, key: string, label: string): string | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ReleaseManifestError('invalid_manifest', `${label}.${key} must be a string when present`)
  }
  return value
}

/** Required finite positive number. */
function numberField(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ReleaseManifestError('invalid_manifest', `${label}.${key} must be a positive integer`)
  }
  return value
}

/** Required SHA-256 hex string. */
function sha256Field(record: Record<string, unknown>, key: string, label: string): string {
  const value = stringField(record, key, label).toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(value)) throw new ReleaseManifestError('invalid_manifest', `${label}.${key} is not a SHA-256 digest`)
  return value
}

/** Required source SHA. */
function sourceShaField(record: Record<string, unknown>, key: string, label: string): string {
  const value = stringField(record, key, label).toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(value)) throw new ReleaseManifestError('invalid_manifest', `${label}.${key} is not a 40-hex source SHA`)
  return value
}

/** Portable combined-archive name for one version/target. */
export function assetNameFor(version: string, target: string): string {
  return `marqdo-harness-${version}-${target}.tar.gz`
}

/**
 * Immutable application-layer name for one version, target and digest.
 *
 * The application layer excludes the Node runtime so an application update
 * reuses a cached Node layer. The digest is part of the name so a changed
 * rebuild cannot overwrite or silently reuse an already published asset.
 */
export function applicationAssetNameFor(version: string, target: string, sha256: string, extension = 'tar.gz'): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new ReleaseManifestError('invalid_manifest', `invalid application asset digest: ${sha256}`)
  if (!/^tar\.(?:gz|xz|zst)$/.test(extension)) throw new ReleaseManifestError('invalid_manifest', `unsupported application archive extension: ${extension}`)
  return `mqdh-app-${version}-${target}-${sha256}.${extension}`
}

/** Asset name for the formal Windows portable ZIP distribution. */
export function portableZipNameFor(version: string): string {
  return `MQDH-${version}-win-x64.zip`
}

/** Sidecar digest name for one asset. */
export function sidecarNameFor(asset: string): string {
  return `${asset}.sha256`
}

/** Tag for one application version. */
export function tagForVersion(version: string): string {
  return `mqdh-v${version}`
}

/** Version embedded in an application tag, or null. */
export function versionFromTag(tag: string): string | null {
  const match = /^mqdh-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)$/.exec(tag)
  return match?.[1] ?? null
}

/** Channel implied by a version: prerelease versions are beta. */
export function channelForVersion(version: string): ReleaseChannel {
  return version.includes('-') ? 'beta' : 'stable'
}

/** Split a version into core and prerelease identifiers. */
function versionParts(version: string): { core: number[]; pre: string[] } {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  if (!match) throw new ReleaseManifestError('invalid_version', `invalid version: ${version}`)
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/** Semver-style comparison (prerelease sorts before the release). */
export function compareVersions(left: string, right: string): number {
  const a = versionParts(left)
  const b = versionParts(right)
  for (let index = 0; index < 3; index++) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index++) {
    const leftId = a.pre[index]
    const rightId = b.pre[index]
    if (leftId === undefined) return -1
    if (rightId === undefined) return 1
    const leftNumber = /^\d+$/.test(leftId) ? Number(leftId) : null
    const rightNumber = /^\d+$/.test(rightId) ? Number(rightId) : null
    if (leftNumber !== null && rightNumber !== null) {
      if (leftNumber !== rightNumber) return leftNumber > rightNumber ? 1 : -1
      continue
    }
    if (leftNumber !== null) return -1
    if (rightNumber !== null) return 1
    if (leftId !== rightId) return leftId < rightId ? -1 : 1
  }
  return 0
}

/** Whether `candidate` is strictly newer than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0
}

/** Evaluate a simple space-separated range (`>=x <y`, `x`, `x.y.z`). */
export function satisfiesRange(version: string, range: string): boolean {
  const trimmed = range.trim()
  if (trimmed === '' || trimmed === '*') return true
  for (const clause of trimmed.split(/\s+/)) {
    const match = /^(>=|<=|>|<|=)?(.+)$/.exec(clause)
    if (!match) return false
    const operator = match[1] ?? '='
    const target = match[2]
    if (target === undefined) return false
    const comparison = compareVersions(version, target)
    if (operator === '>=' && comparison < 0) return false
    if (operator === '<=' && comparison > 0) return false
    if (operator === '>' && comparison <= 0) return false
    if (operator === '<' && comparison >= 0) return false
    if (operator === '=' && comparison !== 0) return false
  }
  return true
}

/** Deterministic JSON used by the detached signature. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

/** Canonical bytes covered by the signature. */
export function signaturePayload(manifest: AppReleaseManifest | Omit<AppReleaseManifest, 'signature'>): Buffer {
  if ('signature' in manifest) {
    const { signature: _signature, ...payload } = manifest
    return Buffer.from(canonicalJson(payload), 'utf8')
  }
  return Buffer.from(canonicalJson(manifest), 'utf8')
}

/** Public-key fingerprint used as `key_id`. */
export function publicKeyId(publicKeyPem: string): string {
  const key = createPublicKey(publicKeyPem)
  const der = key.export({ type: 'spki', format: 'der' })
  return `ed25519:${createHash('sha256').update(der).digest('hex').slice(0, 16)}`
}

/** Validate one parsed manifest document. */
export function parseAppReleaseManifest(raw: unknown): AppReleaseManifest {
  const record = asRecord(raw, 'manifest')
  if (record.schema !== APP_RELEASE_SCHEMA || record.schema_version !== APP_RELEASE_SCHEMA_VERSION) {
    throw new ReleaseManifestError('unsupported_schema', `unsupported manifest schema: ${String(record.schema)} v${String(record.schema_version)}`)
  }
  const app = asRecord(record.app, 'app')
  if (app.name !== 'marqdo-harness' || app.command !== 'mqdh') {
    throw new ReleaseManifestError('invalid_manifest', 'app.name/app.command do not identify Marqdo Harness')
  }
  const version = stringField(app, 'version', 'app')
  const asset = asRecord(record.asset, 'asset')
  const assetTarget = stringField(asset, 'target', 'asset')
  const assetName = stringField(asset, 'name', 'asset')
  const assetSha = sha256Field(asset, 'sha256', 'asset')
  const nameExtension = /\.(tar\.(?:gz|xz|zst))$/.exec(assetName)?.[1] ?? 'tar.gz'
  if (assetName !== applicationAssetNameFor(version, assetTarget, assetSha, nameExtension)
    && assetName !== assetNameFor(version, assetTarget)) {
    throw new ReleaseManifestError('invalid_manifest', `asset name ${assetName} does not match version/target/digest`)
  }
  let nodeArtifact: AppReleaseNodeArtifact | undefined
  if (record.node_artifact !== undefined) {
    const node = asRecord(record.node_artifact, 'node_artifact')
    if (node.role !== 'node') throw new ReleaseManifestError('invalid_manifest', 'node_artifact.role must be node')
    const nodeVersion = stringField(node, 'version', 'node_artifact')
    const nodeTarget = stringField(node, 'target', 'node_artifact')
    if (!/^[0-9]+(?:\.[0-9]+){1,2}(?:-[0-9A-Za-z.-]+)?$/.test(nodeVersion)) {
      throw new ReleaseManifestError('invalid_manifest', `invalid node_artifact.version: ${nodeVersion}`)
    }
    if (nodeTarget !== assetTarget) {
      throw new ReleaseManifestError('invalid_manifest', 'node_artifact.target and asset.target disagree')
    }
    const nodeName = stringField(node, 'name', 'node_artifact')
    const nodeSha = sha256Field(node, 'sha256', 'node_artifact')
    const expectedNodeName = `mqdh-node-${nodeVersion}-${nodeTarget}-${nodeSha}`
    if (!(nodeName === `${expectedNodeName}.tar.gz` || nodeName === `${expectedNodeName}.tar.xz` || nodeName === `${expectedNodeName}.tar.zst`)) {
      throw new ReleaseManifestError('invalid_manifest', `node_artifact.name ${nodeName} does not match version/target/digest`)
    }
    nodeArtifact = {
      role: 'node',
      version: nodeVersion,
      name: nodeName,
      size: numberField(node, 'size', 'node_artifact'),
      sha256: nodeSha,
      target: nodeTarget,
    }
  }
  const platform = asRecord(record.platform, 'platform')
  if (stringField(platform, 'target', 'platform') !== assetTarget) {
    throw new ReleaseManifestError('invalid_manifest', 'platform.target and asset.target disagree')
  }
  const channel = stringField(record, 'channel', 'manifest')
  if (!(RELEASE_CHANNELS as readonly string[]).includes(channel)) {
    throw new ReleaseManifestError('invalid_manifest', `unknown channel: ${channel}`)
  }
  const compatibility = asRecord(record.compatibility, 'compatibility')
  const protocols = asRecord(compatibility.protocols, 'compatibility.protocols')
  if (protocols.analysis !== 'marqdo.analysis' || protocols.observation !== 'marqdo.observation') {
    throw new ReleaseManifestError('protocol_mismatch', 'manifest does not implement the current marqdo.analysis / marqdo.observation contracts')
  }
  const rawLimits = record.known_limits
  let knownLimits: string[] = []
  if (rawLimits !== undefined) {
    if (!Array.isArray(rawLimits) || !rawLimits.every(item => typeof item === 'string')) {
      throw new ReleaseManifestError('invalid_manifest', 'known_limits must be a string array')
    }
    knownLimits = rawLimits as string[]
  }
  let signature: AppReleaseSignature | undefined
  if (record.signature !== undefined) {
    const sig = asRecord(record.signature, 'signature')
    if (sig.algorithm !== 'ed25519') throw new ReleaseManifestError('invalid_manifest', 'unsupported signature algorithm')
    signature = {
      algorithm: 'ed25519',
      key_id: stringField(sig, 'key_id', 'signature'),
      value: stringField(sig, 'value', 'signature'),
    }
  }
  const parsed: AppReleaseManifest = {
    schema: APP_RELEASE_SCHEMA,
    schema_version: APP_RELEASE_SCHEMA_VERSION,
    app: {
      name: 'marqdo-harness',
      command: 'mqdh',
      version,
      source_sha: sourceShaField(app, 'source_sha', 'app'),
      dsh_upstream_sha: sourceShaField(app, 'dsh_upstream_sha', 'app'),
      node: stringField(app, 'node', 'app'),
    },
    platform: {
      target: assetTarget,
      os: stringField(platform, 'os', 'platform'),
      arch: stringField(platform, 'arch', 'platform'),
      min_glibc: optionalString(platform, 'min_glibc', 'platform'),
      minimum_os: optionalString(platform, 'minimum_os', 'platform'),
    },
    channel: channel as ReleaseChannel,
    asset: {
      name: assetName,
      size: numberField(asset, 'size', 'asset'),
      sha256: assetSha,
      target: assetTarget,
    },
    ...(nodeArtifact === undefined ? {} : { node_artifact: nodeArtifact }),
    compatibility: {
      cli: stringField(compatibility, 'cli', 'compatibility'),
      bundle: stringField(compatibility, 'bundle', 'compatibility'),
      protocols: { analysis: 'marqdo.analysis', observation: 'marqdo.observation' },
      node: stringField(compatibility, 'node', 'compatibility'),
    },
    known_limits: [...knownLimits],
    published_at: stringField(record, 'published_at', 'manifest'),
    ...(signature === undefined ? {} : { signature }),
  }
  return parsed
}

/** Read and validate a manifest from UTF-8 JSON text. */
export function readAppReleaseManifest(text: string): AppReleaseManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new ReleaseManifestError('invalid_json', 'release manifest is not valid JSON')
  }
  return parseAppReleaseManifest(parsed)
}

/**
 * Verify the detached Ed25519 signature.
 * @param manifest - parsed manifest.
 * @param publicKeyPem - trusted public key; required when a signature is present.
 */
export function verifyAppReleaseSignature(
  manifest: AppReleaseManifest,
  publicKeyPem?: string,
  detached?: AppReleaseSignature | null,
): SignatureStatus {
  const signature = detached ?? manifest.signature
  if (signature === undefined) return { status: 'unsigned' }
  if (publicKeyPem === undefined || publicKeyPem.trim() === '') {
    throw new ReleaseManifestError('signature_key_missing', 'the manifest is signed but no trusted public key is configured')
  }
  const expectedKey = publicKeyId(publicKeyPem)
  if (expectedKey !== signature.key_id) {
    throw new ReleaseManifestError('signature_key_mismatch', `signature key ${signature.key_id} does not match ${expectedKey}`)
  }
  const valid = verifySignature(null, signaturePayload(manifest), publicKeyPem, Buffer.from(signature.value, 'base64'))
  if (!valid) throw new ReleaseManifestError('signature_invalid', 'release manifest signature is invalid')
  return { status: 'verified', key_id: expectedKey }
}

/** Sign a manifest payload with an Ed25519 private key (release pipeline only). */
export function signAppReleaseManifest(
  manifest: Omit<AppReleaseManifest, 'signature'>,
  privateKeyPem: string,
  publicKeyPem: string,
): AppReleaseManifest {
  const keyId = publicKeyId(publicKeyPem)
  const value = signBytes(null, signaturePayload(manifest), privateKeyPem).toString('base64')
  return { ...manifest, signature: { algorithm: 'ed25519', key_id: keyId, value } }
}

/** Compatibility evaluation input. */
export interface CompatibilityInput {
  readonly target: string
  readonly node: string
  readonly glibc: string | null
  readonly cliVersion: string | null
}

/** Compatibility verdict. */
export interface CompatibilityVerdict {
  readonly compatible: boolean
  readonly reasons: readonly string[]
}

/** Compare a dotted version against a minimum. */
function versionAtLeast(version: string, minimum: string): boolean {
  const left = version.replace(/^v/, '').split(/[^0-9]+/).filter(Boolean).map(Number)
  const right = minimum.replace(/^v/, '').split(/[^0-9]+/).filter(Boolean).map(Number)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return true
}

/** Evaluate the manifest's compatibility claims against the running host. */
export function checkCompatibility(manifest: AppReleaseManifest, input: CompatibilityInput): CompatibilityVerdict {
  const reasons: string[] = []
  if (manifest.platform.target !== input.target) {
    reasons.push(`artifact targets ${manifest.platform.target}, host is ${input.target}`)
  }
  if (manifest.platform.min_glibc !== null && input.glibc !== null
    && !versionAtLeast(input.glibc, manifest.platform.min_glibc)) {
    reasons.push(`glibc ${input.glibc} is below the artifact minimum ${manifest.platform.min_glibc}`)
  }
  if (!satisfiesRange(input.node.replace(/^v/, ''), manifest.compatibility.node)) {
    reasons.push(`Node ${input.node} is outside ${manifest.compatibility.node}`)
  }
  if (input.cliVersion !== null && !satisfiesRange(input.cliVersion.replace(/^v/, ''), manifest.compatibility.cli)) {
    reasons.push(`Marqdo CLI ${input.cliVersion} is outside ${manifest.compatibility.cli}`)
  }
  return { compatible: reasons.length === 0, reasons }
}
