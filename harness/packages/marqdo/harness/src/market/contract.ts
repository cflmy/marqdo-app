/**
 * Market and capability data contracts.
 *
 * The market index is a rebuildable projection of user-configured sources. The
 * capability store is authoritative user state: installed versions, the active
 * version and the scopes where a capability is visible. Neither duplicates the
 * project lock, the extension manifest parser or the CLI Tool registry.
 *
 * @module @marqdo/mqdh-harness/market/contract
 */

import { verify as verifyCrypto } from 'node:crypto'
import { MarketError } from './errors.ts'

/** Kinds that can appear in the market. Std and private knowledge never do. */
export const MARKET_KINDS = ['ext', 'tool'] as const

/** One market-installable kind. */
export type MarketKind = (typeof MARKET_KINDS)[number]

/** Index entry availability. */
export type MarketAvailability = 'available' | 'unavailable' | 'stale'

/** How an entry changed relative to the previous projection. */
export type MarketChange = 'new' | 'changed' | 'unchanged' | 'stale'

/** Display-only signature state; no central trust decision is made here. */
export interface MarketSignature {
  readonly status: 'unsigned' | 'present' | 'verified' | 'invalid'
  readonly algorithm: string | null
  readonly key_id: string | null
  readonly value: string | null
}

/** One install asset. Exactly one of `url` and `relative` is set. */
export interface MarketAsset {
  readonly name: string
  readonly size: number | null
  readonly sha256: string
  /** Remote asset URL (Gitea source). */
  readonly url: string | null
  /** Path relative to a directory source root. */
  readonly relative: string | null
}

/** One declared dependency edge in a market entry. */
export interface MarketDependency {
  readonly id: string
  readonly version: string | null
}

/** Declared build/install instructions. Executed only with explicit consent. */
export interface MarketBuild {
  readonly required: boolean
  readonly command: readonly string[]
  readonly instructions: string | null
}

/** Display manifest published by the entry or derived from its release. */
export interface MarketManifest {
  readonly mechanisms: readonly string[]
  readonly tools: readonly string[]
  readonly skills: readonly string[]
  readonly capabilities: readonly string[]
  readonly permissions: readonly string[]
  readonly effects: readonly string[]
  readonly dependencies: readonly MarketDependency[]
  readonly min_cli: string | null
  readonly min_protocol: string | null
  readonly build: MarketBuild | null
}

/** One projected market entry. */
/** Parse a persisted source kind without collapsing the public forges to Gitea. */
function parseSourceKind(value: string, label: string): 'gitea' | 'github' | 'gitee' | 'directory' {
  if (value === 'gitea' || value === 'github' || value === 'gitee' || value === 'directory') return value
  throw new Error(`${label}.source_kind is not gitea, github, gitee or directory: ${value}`)
}

export interface MarketEntry {
  /** `${source_id}:${kind}:${id}`; versions are selected at install time. */
  readonly key: string
  readonly source_id: string
  readonly source_label: string
  readonly source_kind: 'gitea' | 'github' | 'gitee' | 'directory'
  readonly kind: MarketKind
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly description: string
  readonly version: string
  readonly channel: 'stable' | 'prerelease'
  readonly platform: string | null
  readonly asset: MarketAsset
  readonly manifest: MarketManifest
  readonly source_sha: string | null
  readonly published_at: string | null
  readonly publisher: string | null
  readonly signature: MarketSignature
  readonly known_limitations: readonly string[]
  readonly risk: string | null
  readonly browser_url: string | null
  readonly availability: MarketAvailability
  readonly unavailable_reason: string | null
  readonly change: MarketChange
  readonly first_seen_at: string
  readonly last_seen_at: string
}

/** Per-source refresh state, retained across failures. */
export interface MarketSourceState {
  readonly id: string
  readonly status: 'never' | 'ok' | 'stale' | 'offline'
  readonly checked_at: string
  readonly error: string | null
  readonly warnings: readonly string[]
  readonly entries: number
}

/** Rebuildable market index. */
export interface MarketIndex {
  readonly schema: 'marqdo.mqdh.market.index'
  readonly schema_version: 1
  readonly generated_at: string
  /** Digest of the source configuration the projection was built from. */
  readonly config_digest: string
  readonly sources: readonly MarketSourceState[]
  readonly entries: readonly MarketEntry[]
}

/** Scope where an installed capability is visible. */
export interface CapabilityScope {
  readonly kind: 'global' | 'session' | 'project'
  /** Session id or workspace digest; `null` for global. */
  readonly id: string | null
  readonly enabled_at: string
}

/** One installed payload version. */
export interface CapabilityVersion {
  readonly version: string
  readonly sha256: string
  readonly size: number
  readonly asset_name: string
  readonly source_sha: string | null
  readonly installed_at: string
  /** Payload path relative to the capability store root. */
  readonly path: string
  readonly manifest: MarketManifest
  readonly signature: MarketSignature
  /** Whether a declared build step was explicitly executed during install. */
  readonly build_executed: boolean
  /** Whether the active Runtime has a Tool install record for this payload. */
  readonly tool_registered: boolean
}

/** One `marqdo.yaml` import recorded by the application. */
export interface CapabilityImport {
  readonly workspace: string
  readonly alias: string
  /** Absolute installed payload path recorded at import time. */
  readonly path: string
  /** Project-relative copy written for the CLI manifest, or `null` for legacy records. */
  readonly project_path: string | null
  readonly at: string
}

/** Authoritative installed capability record. */
export interface CapabilityRecord {
  readonly key: string
  readonly source_id: string
  readonly source_label: string
  readonly source_kind: 'gitea' | 'github' | 'gitee' | 'directory'
  readonly kind: MarketKind
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly versions: readonly CapabilityVersion[]
  /** SHA-256 of the active version, or `null` before the first activation. */
  readonly active: string | null
  readonly enabled: readonly CapabilityScope[]
  readonly imports: readonly CapabilityImport[]
}

/** Authoritative capability store index. */
export interface CapabilityIndex {
  readonly schema: 'marqdo.mqdh.capabilities'
  readonly schema_version: 1
  readonly capabilities: readonly CapabilityRecord[]
}

/** One audit record; never contains private content. */
export interface CapabilityAudit {
  readonly at: string
  readonly action:
    | 'install'
    | 'activate'
    | 'enable'
    | 'disable'
    | 'uninstall'
    | 'project-import'
    | 'project-lock'
    | 'build'
  readonly key: string
  readonly source_id: string
  readonly version: string | null
  readonly sha256: string | null
  readonly scope: string | null
  readonly result: 'ok' | 'failed'
  readonly detail: string | null
}

/** Read a plain object, or `undefined` when the value is not an object. */
export function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** Read a required non-empty string. */
export function requiredString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MarketError('market.config_invalid', `${label}.${key} must be a non-empty string`)
  }
  return value
}

/** Read an optional string, treating `null` as absent. */
export function optionalString(record: Record<string, unknown>, key: string, label: string): string | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new MarketError('market.config_invalid', `${label}.${key} must be a string`)
  return value
}

/** Read an optional boolean. */
export function optionalBoolean(record: Record<string, unknown>, key: string, label: string): boolean | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'boolean') throw new MarketError('market.config_invalid', `${label}.${key} must be a boolean`)
  return value
}

/** Read an optional integer. */
export function optionalInteger(record: Record<string, unknown>, key: string, label: string, min = 0): number | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new MarketError('market.config_invalid', `${label}.${key} must be an integer >= ${min}`)
  }
  return value
}

/** Read an optional string array, rejecting non-string members. */
export function stringList(record: Record<string, unknown>, key: string, label: string): string[] {
  const value = record[key]
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
    throw new MarketError('market.config_invalid', `${label}.${key} must be a string array`)
  }
  return value
}

/** Reject unknown keys so a typo cannot silently change meaning. */
export function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new MarketError('market.config_invalid', `unknown ${label} key: ${key}`)
    }
  }
}

/** Stable entry key. Source identity keeps same-id entries from different sources apart. */
export function entryKey(sourceId: string, kind: MarketKind, id: string): string {
  return `${sourceId}:${kind}:${id}`
}

/** Convert arbitrary text to a safe single path segment. */
export function safeSegment(value: string): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  if (normalized === '' || normalized === '.' || normalized === '..') {
    throw new MarketError('market.install_failed', `value is not a safe path segment: ${value}`)
  }
  return normalized
}

/** Compare semver-ish versions, newest first semantics through a sign. */
export function compareVersions(left: string, right: string): number {
  const split = (value: string): { main: number[]; pre: string[] } => {
    const [mainPart = '', prePart] = value.replace(/^v/, '').split('-', 2)
    const main = mainPart.split('.').map(part => Number.parseInt(part, 10)).filter(Number.isFinite)
    return { main, pre: prePart === undefined ? [] : prePart.split('.') }
  }
  const a = split(left)
  const b = split(right)
  for (let index = 0; index < Math.max(a.main.length, b.main.length); index++) {
    const diff = (b.main[index] ?? 0) - (a.main[index] ?? 0)
    if (diff !== 0) return diff
  }
  if (a.pre.length === 0 && b.pre.length === 0) return left.localeCompare(right, 'en')
  if (a.pre.length === 0) return -1
  if (b.pre.length === 0) return 1
  return b.pre.join('.').localeCompare(a.pre.join('.'), 'en', { numeric: true })
}

/** Empty display manifest used when a release publishes no market metadata. */
export function emptyManifest(): MarketManifest {
  return {
    mechanisms: [],
    tools: [],
    skills: [],
    capabilities: [],
    permissions: [],
    effects: [],
    dependencies: [],
    min_cli: null,
    min_protocol: null,
    build: null,
  }
}

/** Parse one manifest object with strict field types. */
export function parseManifest(value: unknown, label: string): MarketManifest {
  if (value === undefined || value === null) return emptyManifest()
  const record = recordOf(value)
  if (record === undefined) throw new MarketError('market.config_invalid', `${label} must be an object`)
  rejectUnknownKeys(record, [
    'mechanisms', 'tools', 'skills', 'capabilities', 'permissions', 'effects',
    'dependencies', 'min_cli', 'min_protocol', 'build',
  ], label)
  const dependencies: MarketDependency[] = []
  const rawDependencies = record.dependencies
  if (rawDependencies !== undefined && rawDependencies !== null) {
    if (!Array.isArray(rawDependencies)) throw new MarketError('market.config_invalid', `${label}.dependencies must be an array`)
    for (const item of rawDependencies) {
      const dep = recordOf(item)
      if (dep === undefined) throw new MarketError('market.config_invalid', `${label}.dependencies entries must be objects`)
      dependencies.push({
        id: requiredString(dep, 'id', `${label}.dependencies`),
        version: optionalString(dep, 'version', `${label}.dependencies`),
      })
    }
  }
  let build: MarketBuild | null = null
  const rawBuild = record.build
  if (rawBuild !== undefined && rawBuild !== null) {
    const buildRecord = recordOf(rawBuild)
    if (buildRecord === undefined) throw new MarketError('market.config_invalid', `${label}.build must be an object`)
    rejectUnknownKeys(buildRecord, ['required', 'command', 'instructions'], `${label}.build`)
    build = {
      required: optionalBoolean(buildRecord, 'required', `${label}.build`) === true,
      command: stringList(buildRecord, 'command', `${label}.build`),
      instructions: optionalString(buildRecord, 'instructions', `${label}.build`),
    }
  }
  return {
    mechanisms: stringList(record, 'mechanisms', label),
    tools: stringList(record, 'tools', label),
    skills: stringList(record, 'skills', label),
    capabilities: stringList(record, 'capabilities', label),
    permissions: stringList(record, 'permissions', label),
    effects: stringList(record, 'effects', label),
    dependencies,
    min_cli: optionalString(record, 'min_cli', label),
    min_protocol: optionalString(record, 'min_protocol', label),
    build,
  }
}

/** Parse one signature object; absence means explicitly unsigned. */
export function parseSignature(value: unknown, label: string): MarketSignature {
  if (value === undefined || value === null) {
    return { status: 'unsigned', algorithm: null, key_id: null, value: null }
  }
  const record = recordOf(value)
  if (record === undefined) throw new MarketError('market.config_invalid', `${label} must be an object`)
  rejectUnknownKeys(record, ['status', 'algorithm', 'key_id', 'value'], label)
  const algorithm = optionalString(record, 'algorithm', label)
  const keyId = optionalString(record, 'key_id', label)
  const signature = optionalString(record, 'value', label)
  if (algorithm === null && keyId === null && signature === null) {
    return { status: 'unsigned', algorithm: null, key_id: null, value: null }
  }
  if (algorithm === null || keyId === null || signature === null) {
    throw new MarketError('market.config_invalid', `${label} needs algorithm, key_id and value`)
  }
  const rawStatus = optionalString(record, 'status', label)
  const status: MarketSignature['status'] = rawStatus === 'verified' || rawStatus === 'invalid' || rawStatus === 'present'
    ? rawStatus
    : 'present'
  return { status, algorithm, key_id: keyId, value: signature }
}

/**
 * Verify a market asset's detached Ed25519 signature against a user-supplied
 * public key. Unsigned entries remain `unsigned` without gatekeeping; entries
 * with a signature but no key remain `present`.
 * @param sha256 - lowercase hex SHA-256 of the verified archive bytes.
 * @param signature - declared signature metadata.
 * @param publicKeyPem - optional PEM-encoded Ed25519 public key.
 * @returns the signature with its verification outcome.
 */
export function verifyMarketSignature(
  sha256: string,
  signature: MarketSignature,
  publicKeyPem?: string,
): MarketSignature {
  if (signature.status === 'unsigned' || signature.value === null) return signature
  if (publicKeyPem === undefined) return { ...signature, status: 'present' }
  if (signature.algorithm?.toLowerCase() !== 'ed25519') {
    return { ...signature, status: 'invalid' }
  }
  try {
    const payload = Buffer.from(`sha256:${sha256.toLowerCase()}`, 'utf8')
    const sigBytes = Buffer.from(signature.value, 'base64')
    const ok = verifyCrypto(null, payload, publicKeyPem, sigBytes)
    return { ...signature, status: ok ? 'verified' : 'invalid' }
  } catch {
    return { ...signature, status: 'invalid' }
  }
}

/** Validate a digest string, normalizing to lowercase bare hex. */
export function digestHex(value: string, label: string): string {
  const match = /^(?:sha256:)?([0-9a-fA-F]{64})$/.exec(value.trim())
  if (match?.[1] === undefined) throw new MarketError('market.config_invalid', `${label} must be a SHA-256 digest`)
  return match[1].toLowerCase()
}

/** Parse and validate a full market index file. */
export function parseMarketIndex(value: unknown): MarketIndex {
  const record = recordOf(value)
  if (record === undefined || record.schema !== 'marqdo.mqdh.market.index' || record.schema_version !== 1) {
    throw new MarketError('market.config_invalid', 'market index has an unsupported schema')
  }
  const generatedAt = requiredString(record, 'generated_at', 'market index')
  const rawSources = record.sources
  const rawEntries = record.entries
  if (!Array.isArray(rawSources) || !Array.isArray(rawEntries)) {
    throw new MarketError('market.config_invalid', 'market index needs sources and entries arrays')
  }
  const sources: MarketSourceState[] = []
  for (const item of rawSources) {
    const source = recordOf(item)
    if (source === undefined) throw new MarketError('market.config_invalid', 'market source state must be an object')
    const status = requiredString(source, 'status', 'market source state')
    if (status !== 'never' && status !== 'ok' && status !== 'stale' && status !== 'offline') {
      throw new MarketError('market.config_invalid', `unknown market source status: ${status}`)
    }
    sources.push({
      id: requiredString(source, 'id', 'market source state'),
      status,
      checked_at: requiredString(source, 'checked_at', 'market source state'),
      error: optionalString(source, 'error', 'market source state'),
      warnings: stringList(source, 'warnings', 'market source state'),
      entries: optionalInteger(source, 'entries', 'market source state') ?? 0,
    })
  }
  const entries: MarketEntry[] = []
  for (const item of rawEntries) {
    const entry = recordOf(item)
    if (entry === undefined) throw new MarketError('market.config_invalid', 'market entry must be an object')
    const kind = requiredString(entry, 'kind', 'market entry')
    if (kind !== 'ext' && kind !== 'tool') throw new MarketError('market.config_invalid', `unknown market entry kind: ${kind}`)
    const asset = recordOf(entry.asset)
    if (asset === undefined) throw new MarketError('market.config_invalid', 'market entry has no asset')
    entries.push({
      key: requiredString(entry, 'key', 'market entry'),
      source_id: requiredString(entry, 'source_id', 'market entry'),
      source_label: requiredString(entry, 'source_label', 'market entry'),
      source_kind: parseSourceKind(requiredString(entry, 'source_kind', 'market entry'), 'market entry'),
      kind,
      id: requiredString(entry, 'id', 'market entry'),
      name: requiredString(entry, 'name', 'market entry'),
      summary: optionalString(entry, 'summary', 'market entry') ?? '',
      description: optionalString(entry, 'description', 'market entry') ?? '',
      version: requiredString(entry, 'version', 'market entry'),
      channel: optionalString(entry, 'channel', 'market entry') === 'prerelease' ? 'prerelease' : 'stable',
      platform: optionalString(entry, 'platform', 'market entry'),
      asset: {
        name: requiredString(asset, 'name', 'market asset'),
        size: optionalInteger(asset, 'size', 'market asset'),
        sha256: digestHex(requiredString(asset, 'sha256', 'market asset'), 'market asset.sha256'),
        url: optionalString(asset, 'url', 'market asset'),
        relative: optionalString(asset, 'relative', 'market asset'),
      },
      manifest: parseManifest(entry.manifest, 'market entry manifest'),
      source_sha: optionalString(entry, 'source_sha', 'market entry'),
      published_at: optionalString(entry, 'published_at', 'market entry'),
      publisher: optionalString(entry, 'publisher', 'market entry'),
      signature: parseSignature(entry.signature, 'market entry signature'),
      known_limitations: stringList(entry, 'known_limitations', 'market entry'),
      risk: optionalString(entry, 'risk', 'market entry'),
      browser_url: optionalString(entry, 'browser_url', 'market entry'),
      availability: (() => {
        const availability = optionalString(entry, 'availability', 'market entry')
        return availability === 'unavailable' ? 'unavailable' : availability === 'stale' ? 'stale' : 'available'
      })(),
      unavailable_reason: optionalString(entry, 'unavailable_reason', 'market entry'),
      change: (() => {
        const change = optionalString(entry, 'change', 'market entry')
        return change === 'new' ? 'new' : change === 'changed' ? 'changed' : change === 'stale' ? 'stale' : 'unchanged'
      })(),
      first_seen_at: requiredString(entry, 'first_seen_at', 'market entry'),
      last_seen_at: requiredString(entry, 'last_seen_at', 'market entry'),
    })
  }
  return {
    schema: 'marqdo.mqdh.market.index',
    schema_version: 1,
    generated_at: generatedAt,
    config_digest: requiredString(record, 'config_digest', 'market index'),
    sources,
    entries,
  }
}

/** Parse the authoritative capability index, failing loud on corruption. */
export function parseCapabilityIndex(value: unknown): CapabilityIndex {
  const record = recordOf(value)
  if (record === undefined || record.schema !== 'marqdo.mqdh.capabilities' || record.schema_version !== 1) {
    throw new MarketError('market.config_invalid', 'capability index has an unsupported schema')
  }
  const raw = record.capabilities
  if (!Array.isArray(raw)) throw new MarketError('market.config_invalid', 'capability index needs a capabilities array')
  const capabilities: CapabilityRecord[] = []
  for (const item of raw) {
    const capability = recordOf(item)
    if (capability === undefined) throw new MarketError('market.config_invalid', 'capability record must be an object')
    const rawVersions = capability.versions
    if (!Array.isArray(rawVersions)) throw new MarketError('market.config_invalid', 'capability versions must be an array')
    const versions: CapabilityVersion[] = rawVersions.map((version) => {
      const entry = recordOf(version)
      if (entry === undefined) throw new MarketError('market.config_invalid', 'capability version must be an object')
      return {
        version: requiredString(entry, 'version', 'capability version'),
        sha256: digestHex(requiredString(entry, 'sha256', 'capability version'), 'capability version.sha256'),
        size: optionalInteger(entry, 'size', 'capability version') ?? 0,
        asset_name: requiredString(entry, 'asset_name', 'capability version'),
        source_sha: optionalString(entry, 'source_sha', 'capability version'),
        installed_at: requiredString(entry, 'installed_at', 'capability version'),
        path: requiredString(entry, 'path', 'capability version'),
        manifest: parseManifest(entry.manifest, 'capability manifest'),
        signature: parseSignature(entry.signature, 'capability signature'),
        build_executed: optionalBoolean(entry, 'build_executed', 'capability version') === true,
        tool_registered: optionalBoolean(entry, 'tool_registered', 'capability version') === true,
      }
    })
    const rawScopes = capability.enabled
    if (rawScopes !== undefined && !Array.isArray(rawScopes)) {
      throw new MarketError('market.config_invalid', 'capability enabled must be an array')
    }
    const enabled: CapabilityScope[] = (rawScopes ?? []).map((scopeValue) => {
      const scope = recordOf(scopeValue)
      if (scope === undefined) throw new MarketError('market.config_invalid', 'capability scope must be an object')
      const kind = requiredString(scope, 'kind', 'capability scope')
      if (kind !== 'global' && kind !== 'session' && kind !== 'project') {
        throw new MarketError('market.config_invalid', `unknown capability scope: ${kind}`)
      }
      return {
        kind,
        id: optionalString(scope, 'id', 'capability scope'),
        enabled_at: requiredString(scope, 'enabled_at', 'capability scope'),
      }
    })
    const rawImports = capability.imports
    if (rawImports !== undefined && !Array.isArray(rawImports)) {
      throw new MarketError('market.config_invalid', 'capability imports must be an array')
    }
    const imports: CapabilityImport[] = (rawImports ?? []).map((importValue) => {
      const item = recordOf(importValue)
      if (item === undefined) throw new MarketError('market.config_invalid', 'capability import must be an object')
      return {
        workspace: requiredString(item, 'workspace', 'capability import'),
        alias: requiredString(item, 'alias', 'capability import'),
        path: requiredString(item, 'path', 'capability import'),
        project_path: optionalString(item, 'project_path', 'capability import'),
        at: requiredString(item, 'at', 'capability import'),
      }
    })
    const kind = requiredString(capability, 'kind', 'capability record')
    if (kind !== 'ext' && kind !== 'tool') throw new MarketError('market.config_invalid', `unknown capability kind: ${kind}`)
    capabilities.push({
      key: requiredString(capability, 'key', 'capability record'),
      source_id: requiredString(capability, 'source_id', 'capability record'),
      source_label: requiredString(capability, 'source_label', 'capability record'),
      source_kind: parseSourceKind(requiredString(capability, 'source_kind', 'capability record'), 'capability record'),
      kind,
      id: requiredString(capability, 'id', 'capability record'),
      name: requiredString(capability, 'name', 'capability record'),
      summary: optionalString(capability, 'summary', 'capability record') ?? '',
      versions,
      active: optionalString(capability, 'active', 'capability record'),
      enabled,
      imports,
    })
  }
  return { schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities }
}

/** Empty capability index. */
export function emptyCapabilityIndex(): CapabilityIndex {
  return { schema: 'marqdo.mqdh.capabilities', schema_version: 1, capabilities: [] }
}

/** Whether one scope grants visibility for the supplied session/project identity. */
export function scopeMatches(scope: CapabilityScope, sessionId: string | null, projectDigest: string | null): boolean {
  if (scope.kind === 'global') return true
  if (scope.kind === 'session') return sessionId !== null && scope.id === sessionId
  return projectDigest !== null && scope.id === projectDigest
}
