/**
 * Dynamic discovery for the market's two source kinds.
 *
 * A Gitea source is discovered from repository topics, explicit repositories or
 * repository owners; nothing about a publisher or entry is compiled into the
 * application. A directory source reads a local `index.json` and its assets, so
 * offline and air-gapped markets use the same entry identity as online ones.
 *
 * Discovery only reads metadata. Installing is a separate, explicit action.
 *
 * @module @marqdo/mqdh-harness/market/discovery
 */

import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { EgressClient, EgressResponse } from '../network/client.ts'
import { NetworkError } from '../network/client.ts'
import { digestFile, readJson, realpathWithin } from '../core/fsx.ts'
import { targetTriple } from '../platform/detect.ts'
import type { MarketSourceConfig } from './config.ts'
import {
  compareVersions, digestHex, entryKey, emptyManifest, optionalString, parseManifest,
  parseSignature, recordOf, requiredString, stringList,
} from './contract.ts'
import type { MarketAsset, MarketEntry, MarketKind, MarketManifest, MarketSignature } from './contract.ts'
import { MARKET_ERROR, MarketError } from './errors.ts'

/** One discovery result for a single source. */
export interface SourceDiscovery {
  readonly entries: readonly MarketEntry[]
  readonly warnings: readonly string[]
}

/** Per-call discovery options. */
export interface DiscoveryOptions {
  readonly platform?: string | undefined
  readonly offline: boolean
  readonly now: () => Date
}

/** Minimal Gitea repository fields used by discovery. */
interface GiteaRepository {
  readonly full_name: string
  readonly name: string
  readonly owner: string
  readonly topics: readonly string[]
  readonly archived: boolean
  readonly empty: boolean
  readonly description: string
}

/** One Gitea release asset. */
interface GiteaAsset {
  readonly name: string
  readonly size: number | null
  readonly url: string
}

/** Minimal Gitea release fields used by discovery. */
interface GiteaRelease {
  readonly tag_name: string
  readonly prerelease: boolean
  readonly draft: boolean
  readonly target_commitish: string | null
  readonly created_at: string | null
  readonly body: string
  readonly assets: readonly GiteaAsset[]
}

/** Metadata published beside a release. */
interface EntryMetadata {
  readonly kind: MarketKind | null
  readonly id: string | null
  readonly name: string | null
  readonly summary: string | null
  readonly description: string | null
  readonly version: string | null
  readonly publisher: string | null
  readonly source_sha: string | null
  readonly manifest: MarketManifest
  readonly signature: MarketSignature
  readonly known_limitations: readonly string[]
  readonly risk: string | null
}

/** One retryable transport failure boundary for market reads. */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])
const MARKET_ATTEMPTS = 3

/** Wait before one bounded retry. */
async function retryDelay(attempt: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 250 * 2 ** (attempt - 1)))
}

/** Request one URL with bounded retries for transient transport/status failures. */
async function marketRequest(
  network: EgressClient,
  options: { url: string; maxBytes: number; timeoutMs: number; headers?: Readonly<Record<string, string>> },
  label: string,
): Promise<EgressResponse> {
  let lastError: unknown
  for (let attempt = 1; attempt <= MARKET_ATTEMPTS; attempt += 1) {
    try {
      const response = await network.request({
        purpose: 'market', url: options.url, method: 'GET', maxBytes: options.maxBytes,
        timeoutMs: options.timeoutMs, ...(options.headers === undefined ? {} : { headers: options.headers }),
      })
      if (RETRYABLE_STATUS.has(response.status) && attempt < MARKET_ATTEMPTS) {
        await retryDelay(attempt)
        continue
      }
      return response
    } catch (error) {
      lastError = error
      if (!(error instanceof NetworkError) || !error.retryable || attempt === MARKET_ATTEMPTS) break
      await retryDelay(attempt)
    }
  }
  if (lastError instanceof NetworkError) throw new MarketError(MARKET_ERROR.refreshFailed, `${label}: ${lastError.code}`)
  throw lastError
}

/** Request one market JSON document through the shared egress client. */
async function marketJson(
  network: EgressClient, url: string, label: string, maxBytes = 2 * 1024 * 1024,
  headers?: Readonly<Record<string, string>>,
): Promise<unknown> {
  const response = await marketRequest(network, { url, maxBytes, timeoutMs: 30_000, ...(headers === undefined ? {} : { headers }) }, label)
  if (response.status < 200 || response.status >= 300) {
    throw new MarketError(MARKET_ERROR.refreshFailed, `${label}: HTTP ${response.status}`)
  }
  const text = response.body.toString('utf8')
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    throw new MarketError(MARKET_ERROR.refreshFailed, `${label}: response is not JSON`)
  }
}

/** Fetch one small text document through the shared egress client. */
async function marketText(network: EgressClient, url: string, label: string, maxBytes = 64 * 1024): Promise<string> {
  const response = await marketRequest(network, { url, maxBytes, timeoutMs: 20_000 }, label)
  if (response.status < 200 || response.status >= 300) {
    throw new MarketError(MARKET_ERROR.refreshFailed, `${label}: HTTP ${response.status}`)
  }
  return response.body.toString('utf8')
}

/** Parse one Gitea repository record. */
function parseRepository(value: unknown, label: string): GiteaRepository {
  const record = recordOf(value)
  if (record === undefined) throw new MarketError(MARKET_ERROR.refreshFailed, `${label}: repository is not an object`)
  const ownerRecord = recordOf(record.owner)
  if (ownerRecord === undefined) throw new MarketError(MARKET_ERROR.refreshFailed, `${label}: repository has no owner`)
  const topics = record.topics
  return {
    full_name: requiredString(record, 'full_name', label),
    name: requiredString(record, 'name', label),
    owner: requiredString(ownerRecord, 'login', `${label}.owner`),
    topics: Array.isArray(topics) ? topics.filter((topic): topic is string => typeof topic === 'string') : [],
    archived: record.archived === true,
    empty: record.empty === true,
    description: optionalString(record, 'description', label) ?? '',
  }
}

/** Parse one Gitea release record. */
function parseRelease(value: unknown, label: string): GiteaRelease {
  const record = recordOf(value)
  if (record === undefined) throw new MarketError(MARKET_ERROR.refreshFailed, `${label}: release is not an object`)
  const rawAssets = record.assets
  const assets: GiteaAsset[] = []
  if (Array.isArray(rawAssets)) {
    for (const item of rawAssets) {
      const asset = recordOf(item)
      if (asset === undefined) continue
      const name = optionalString(asset, 'name', `${label}.asset`)
      const url = optionalString(asset, 'browser_download_url', `${label}.asset`)
      if (name === null || url === null) continue
      assets.push({ name, size: typeof asset.size === 'number' ? asset.size : null, url })
    }
  }
  return {
    tag_name: requiredString(record, 'tag_name', label),
    prerelease: record.prerelease === true,
    draft: record.draft === true,
    target_commitish: optionalString(record, 'target_commitish', label),
    created_at: optionalString(record, 'created_at', label),
    body: optionalString(record, 'body', label) ?? '',
    assets,
  }
}

/** Discover repositories for one Gitea or GitHub source. */
async function giteaRepositories(
  source: MarketSourceConfig,
  network: EgressClient,
): Promise<{ repositories: GiteaRepository[]; warnings: string[] }> {
  if (source.base === null) throw new MarketError(MARKET_ERROR.configInvalid, `source ${source.id} has no base`)
  const base = source.base
  const github = source.kind === 'github'
  const gitee = source.kind === 'gitee'
  const api = github || gitee ? base : `${base}/api/v1`
  const headers = github
    ? { Accept: 'application/vnd.github+json', 'User-Agent': 'mqdh-market' }
    : undefined
  const repositories = new Map<string, GiteaRepository>()
  const warnings: string[] = []
  const add = (value: unknown, label: string): void => {
    try {
      const repository = parseRepository(value, label)
      if (repository.archived || repository.empty) return
      repositories.set(repository.full_name, repository)
    } catch (error) {
      if (error instanceof MarketError) warnings.push(error.message)
      else throw error
    }
  }
  for (const name of source.repositories) {
    try {
      add(await marketJson(network, `${api}/repos/${name}`, `repository ${name}`, 2 * 1024 * 1024, headers), `repository ${name}`)
    } catch (error) {
      if (error instanceof MarketError) warnings.push(error.message)
      else throw error
    }
  }
  const search = async (topic: string): Promise<void> => {
    const url = github
      ? `${api}/search/repositories?q=${encodeURIComponent(`topic:${topic}`)}&per_page=50`
      : `${api}/repos/search?q=${encodeURIComponent(topic)}&topic=true&limit=50`
    const parsed = await marketJson(network, url, `topic ${topic}`, 2 * 1024 * 1024, headers)
    const record = recordOf(parsed)
    const data = record === undefined ? undefined : (github ? record.items : record.data)
    if (!Array.isArray(data)) {
      throw new MarketError(MARKET_ERROR.refreshFailed, `topic ${topic}: response has no ${github ? 'items' : 'data'} array`)
    }
    for (const item of data) add(item, `topic ${topic}`)
  }
  for (const topic of source.topics) await search(topic)
  if (source.topics.length === 0) {
    for (const owner of source.owners) {
      const url = github
        ? `${api}/users/${owner}/repos?per_page=50&type=public`
        : gitee
          ? `${api}/users/${owner}/repos?per_page=50`
          : `${api}/users/${owner}/repos?limit=50`
      const parsed = await marketJson(network, url, `repositories of ${owner}`, 2 * 1024 * 1024, headers)
      if (!Array.isArray(parsed)) {
        throw new MarketError(MARKET_ERROR.refreshFailed, `repositories of ${owner}: response is not an array`)
      }
      for (const item of parsed) add(item, `repositories of ${owner}`)
    }
  }
  const allowedOwners = new Set(source.owners)
  const filtered = [...repositories.values()].filter(repository => (
    allowedOwners.size === 0 || allowedOwners.has(repository.owner)
  ))
  return { repositories: filtered, warnings }
}

/** Select the installable platform archive (`.tar.gz` or `.zip`) from one release. */
export function selectAsset(release: { readonly assets: readonly GiteaAsset[] }, platform: string): GiteaAsset | undefined {
  const archives = release.assets.filter(asset => asset.name.endsWith('.tar.gz') || asset.name.endsWith('.zip'))
  const preferZip = platform.includes('windows')
  const preferredExt = preferZip ? '.zip' : '.tar.gz'
  const matchesPlatform = archives.filter(asset => asset.name.includes(platform))
  const exact = matchesPlatform.find(asset => asset.name.endsWith(preferredExt)) ?? matchesPlatform[0]
  if (exact !== undefined) return exact
  const matchesNoarch = archives.filter(asset => asset.name.includes('noarch'))
  return matchesNoarch.find(asset => asset.name.endsWith(preferredExt)) ?? matchesNoarch[0]
}

/** Derive a stable display summary from a release body. */
function bodySummary(body: string): string {
  const line = body.split('\n').map(value => value.trim()).find(value => value !== '' && !value.startsWith('#'))
  return line === undefined ? '' : line.slice(0, 240)
}

/** Parse optional published market metadata. */
function parseEntryMetadata(value: unknown): EntryMetadata {
  const record = recordOf(value)
  if (record === undefined) throw new MarketError(MARKET_ERROR.configInvalid, 'market-entry.json must be an object')
  const rawKind = optionalString(record, 'kind', 'market-entry.json')
  if (rawKind !== null && rawKind !== 'ext' && rawKind !== 'tool') {
    throw new MarketError(MARKET_ERROR.configInvalid, `market-entry.json kind is not ext/tool: ${rawKind}`)
  }
  return {
    kind: rawKind,
    id: optionalString(record, 'id', 'market-entry.json'),
    name: optionalString(record, 'name', 'market-entry.json'),
    summary: optionalString(record, 'summary', 'market-entry.json'),
    description: optionalString(record, 'description', 'market-entry.json'),
    version: optionalString(record, 'version', 'market-entry.json'),
    publisher: optionalString(record, 'publisher', 'market-entry.json'),
    source_sha: optionalString(record, 'source_sha', 'market-entry.json'),
    manifest: parseManifest(record.manifest, 'market-entry.json.manifest'),
    signature: parseSignature(record.signature, 'market-entry.json.signature'),
    known_limitations: stringList(record, 'known_limitations', 'market-entry.json'),
    risk: optionalString(record, 'risk', 'market-entry.json'),
  }
}

/** Derive the CLI Tool command from a repository name when no metadata exists. */
function commandForRepository(repositoryName: string): string {
  return repositoryName.startsWith('marqdo-') ? repositoryName.slice('marqdo-'.length) : repositoryName
}

/** Derive a display manifest for legacy tool releases without market metadata. */
function derivedToolManifest(repositoryName: string): MarketManifest {
  const command = commandForRepository(repositoryName)
  return { ...emptyManifest(), tools: [command], capabilities: [command] }
}

/** Resolve the entry kind from repository topics or the source default. */
function kindOf(repository: GiteaRepository, source: MarketSourceConfig): MarketKind | null {
  const ext = repository.topics.includes('marqdo-ext')
  const tool = repository.topics.includes('marqdo-tool')
  if (ext && !tool) return 'ext'
  if (tool && !ext) return 'tool'
  // Gitee mirrors carry no topics. Their repository names are still the public
  // naming contract (`marqdo-ext-*`, `marqdo-tool-*`), so use that before the
  // source default instead of dropping every mirror repository.
  if (source.kind === 'gitee') {
    if (repository.name === 'marqdo-ext' || repository.name.startsWith('marqdo-ext-')) return 'ext'
    if (repository.name === 'marqdo-tool' || repository.name.startsWith('marqdo-tool-')) return 'tool'
  }
  return source.default_kind
}

/** Read the digest sidecar or release evidence for one asset. */
async function assetDigest(
  network: EgressClient,
  release: GiteaRelease,
  asset: GiteaAsset,
): Promise<string | null> {
  const sidecar = release.assets.find(candidate => candidate.name === `${asset.name}.sha256`)
  if (sidecar !== undefined) {
    const text = await marketText(network, sidecar.url, `digest ${asset.name}`, 4096)
    const match = /([0-9a-fA-F]{64})/.exec(text)
    if (match?.[1] !== undefined) return match[1].toLowerCase()
  }
  const evidence = release.assets.find(candidate => candidate.name === 'release-evidence.json')
  if (evidence !== undefined) {
    const parsed = await marketJson(network, evidence.url, `evidence ${asset.name}`)
    const record = recordOf(parsed)
    const assets = record?.assets
    if (Array.isArray(assets)) {
      for (const item of assets) {
        const entry = recordOf(item)
        if (entry === undefined) continue
        const name = optionalString(entry, 'name', 'release evidence')
        const sha = optionalString(entry, 'sha256', 'release evidence')
        if (name === asset.name && sha !== null) return digestHex(sha, 'release evidence')
      }
    }
  }
  return null
}

/** Read source SHA from release evidence when `target_commitish` is a branch. */
async function releaseSourceSha(network: EgressClient, release: GiteaRelease, metadata: EntryMetadata | null): Promise<string | null> {
  if (metadata?.source_sha !== null && metadata?.source_sha !== undefined) return metadata.source_sha
  if (release.target_commitish !== null && /^[0-9a-f]{40}$/.test(release.target_commitish)) return release.target_commitish
  const evidence = release.assets.find(candidate => candidate.name === 'release-evidence.json')
  if (evidence === undefined) return null
  try {
    const parsed = await marketJson(network, evidence.url, 'release evidence')
    const record = recordOf(parsed)
    const sha = record === undefined ? null : optionalString(record, 'source_sha', 'release evidence')
    return sha !== null && /^[0-9a-f]{40}$/.test(sha) ? sha : null
  } catch {
    return null
  }
}

/** Build one entry with explicit identity and timestamps. */
function makeEntry(input: {
  source: MarketSourceConfig
  kind: MarketKind
  id: string
  name: string
  summary: string
  description: string
  version: string
  channel: 'stable' | 'prerelease'
  platform: string | null
  asset: MarketAsset
  manifest: MarketManifest
  sourceSha: string | null
  publishedAt: string | null
  publisher: string | null
  signature: MarketSignature
  knownLimitations: readonly string[]
  risk: string | null
  browserUrl: string | null
  now: string
}): MarketEntry {
  return {
    key: entryKey(input.source.id, input.kind, input.id),
    source_id: input.source.id,
    source_label: input.source.label,
    source_kind: input.source.kind,
    kind: input.kind,
    id: input.id,
    name: input.name,
    summary: input.summary,
    description: input.description,
    version: input.version,
    channel: input.channel,
    platform: input.platform,
    asset: input.asset,
    manifest: input.manifest,
    source_sha: input.sourceSha,
    published_at: input.publishedAt,
    publisher: input.publisher,
    signature: input.signature,
    known_limitations: input.knownLimitations,
    risk: input.risk,
    browser_url: input.browserUrl,
    availability: 'available',
    unavailable_reason: null,
    change: 'unchanged',
    first_seen_at: input.now,
    last_seen_at: input.now,
  }
}

/** Discover one Gitea repository's newest installable release. */
async function giteaEntry(
  source: MarketSourceConfig,
  repository: GiteaRepository,
  network: EgressClient,
  options: DiscoveryOptions,
  warnings: string[],
): Promise<MarketEntry | null> {
  const base = source.base
  if (base === null) return null
  const kind = kindOf(repository, source)
  if (kind === null) {
    warnings.push(`${repository.full_name}: no marqdo-ext/marqdo-tool topic and no source default_kind`)
    return null
  }
  const github = source.kind === 'github'
  const gitee = source.kind === 'gitee'
  const api = github || gitee ? base : `${base}/api/v1`
  const headers = github
    ? { Accept: 'application/vnd.github+json', 'User-Agent': 'mqdh-market' }
    : undefined
  let releasesValue: unknown
  try {
    const url = github
      ? `${api}/repos/${repository.full_name}/releases?per_page=30`
      : `${api}/repos/${repository.full_name}/releases?limit=30`
    releasesValue = await marketJson(network, url, `releases of ${repository.full_name}`, 2 * 1024 * 1024, headers)
  } catch (error) {
    warnings.push(error instanceof Error ? error.message : String(error))
    return null
  }
  if (!Array.isArray(releasesValue)) {
    warnings.push(`${repository.full_name}: release list is not an array`)
    return null
  }
  const platform = options.platform ?? targetTriple()
  const releases = releasesValue
    .map((value, index) => {
      try {
        return parseRelease(value, `release ${index}`)
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : String(error))
        return null
      }
    })
    .filter((release): release is GiteaRelease => release !== null && !release.draft)
    .sort((left, right) => compareVersions(left.tag_name, right.tag_name))
  for (const release of releases) {
    const asset = selectAsset(release, platform)
    if (asset === undefined) continue
    const allowedAssetPrefix = github ? 'https://github.com/' : gitee ? 'https://gitee.com/' : `${base}/`
    if (!asset.url.startsWith(allowedAssetPrefix)) {
      warnings.push(`${repository.full_name}@${release.tag_name}: asset URL is outside ${allowedAssetPrefix}`)
      continue
    }
    let metadata: EntryMetadata | null = null
    const metadataAsset = release.assets.find(candidate => candidate.name === 'market-entry.json' || candidate.name === 'marqdo-market.json')
    if (metadataAsset !== undefined) {
      try {
        metadata = parseEntryMetadata(await marketJson(network, metadataAsset.url, `${repository.full_name} market metadata`, 1024 * 1024))
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : String(error))
        continue
      }
      if (metadata.kind !== null && metadata.kind !== kind) {
        warnings.push(`${repository.full_name}: metadata kind ${metadata.kind} disagrees with repository topics`)
        continue
      }
    }
    let sha: string | null
    try {
      sha = await assetDigest(network, release, asset)
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error))
      continue
    }
    if (sha === null) {
      warnings.push(`${repository.full_name}@${release.tag_name}: asset ${asset.name} has no SHA-256 sidecar`)
      continue
    }
    const sourceSha = await releaseSourceSha(network, release, metadata)
    const version = metadata?.version ?? release.tag_name.replace(/^v/, '')
    const command = commandForRepository(repository.name)
    const manifest = metadata?.manifest ?? (kind === 'tool' ? derivedToolManifest(repository.name) : emptyManifest())
    const summary = metadata?.summary ?? (bodySummary(release.body) || repository.description)
    return makeEntry({
      source,
      kind,
      id: metadata?.id ?? repository.name,
      name: metadata?.name ?? repository.name,
      summary,
      description: (metadata?.description ?? release.body).slice(0, 4000),
      version,
      channel: release.prerelease ? 'prerelease' : 'stable',
      platform,
      asset: { name: asset.name, size: asset.size, sha256: sha, url: asset.url, relative: null },
      manifest: kind === 'tool' && manifest.tools.length === 0 ? { ...manifest, tools: [command] } : manifest,
      sourceSha,
      publishedAt: release.created_at,
      publisher: metadata?.publisher ?? repository.owner,
      signature: metadata?.signature ?? { status: 'unsigned', algorithm: null, key_id: null, value: null },
      knownLimitations: metadata?.known_limitations ?? [],
      risk: metadata?.risk ?? null,
      browserUrl: github
        ? `https://github.com/${repository.full_name}/releases/tag/${release.tag_name}`
        : gitee
          ? `https://gitee.com/${repository.full_name}/releases/tag/${release.tag_name}`
          : `${base}/${repository.full_name}/releases/tag/${release.tag_name}`,
      now: options.now().toISOString(),
    })
  }
  warnings.push(`${repository.full_name}: no installable ${platform} release`)
  return null
}

/** Parse and validate one directory index entry. */
async function directoryEntry(
  source: MarketSourceConfig,
  value: unknown,
  index: number,
  options: DiscoveryOptions,
  warnings: string[],
): Promise<MarketEntry | null> {
  if (source.path === null) return null
  const label = `directory entry ${index}`
  try {
    const record = recordOf(value)
    if (record === undefined) throw new MarketError(MARKET_ERROR.configInvalid, `${label} must be an object`)
    const kind = optionalString(record, 'kind', label) ?? source.default_kind
    if (kind !== 'ext' && kind !== 'tool') throw new MarketError(MARKET_ERROR.configInvalid, `${label}.kind must be ext or tool`)
    const id = requiredString(record, 'id', label)
    const version = requiredString(record, 'version', label)
    const rawAsset = recordOf(record.asset)
    if (rawAsset === undefined) throw new MarketError(MARKET_ERROR.configInvalid, `${label}.asset must be an object`)
    const assetName = requiredString(rawAsset, 'name', `${label}.asset`)
    const assetRelative = requiredString(rawAsset, 'path', `${label}.asset`)
    if (isAbsolute(assetRelative) || assetRelative.split(/[\\/]/).includes('..')) {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label}.asset.path must stay below the source directory`)
    }
    const root = await realpath(source.path)
    const absolute = resolve(join(root, assetRelative))
    const rel = relative(root, absolute)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label}.asset.path escapes the source directory`)
    }
    const info = await lstat(absolute).catch(() => undefined)
    if (info === undefined) throw new MarketError(MARKET_ERROR.configInvalid, `${label}.asset.path is not a regular file`)
    if (info.isSymbolicLink()) throw new MarketError(MARKET_ERROR.archiveUnsafe, `${label}.asset.path is a symbolic link`)
    if (!info.isFile()) throw new MarketError(MARKET_ERROR.configInvalid, `${label}.asset.path is not a regular file`)
    await realpathWithin(root, absolute, 'market asset')
    const actualDigest = (await digestFile(absolute)).slice('sha256:'.length)
    const actualSize = (await stat(absolute)).size
    const declaredDigest = optionalString(rawAsset, 'sha256', `${label}.asset`)
    if (declaredDigest !== null && digestHex(declaredDigest, `${label}.asset.sha256`) !== actualDigest) {
      throw new MarketError(MARKET_ERROR.digestMismatch, `${label}.asset.sha256 does not match ${assetName}`)
    }
    const declaredSize = typeof rawAsset.size === 'number' ? rawAsset.size : null
    if (declaredSize !== null && declaredSize !== actualSize) {
      throw new MarketError(MARKET_ERROR.digestMismatch, `${label}.asset.size does not match ${assetName}`)
    }
    const metadata = parseEntryMetadata(record)
    if (metadata.kind !== null && metadata.kind !== kind) {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label}.kind disagrees with metadata`)
    }
    return makeEntry({
      source,
      kind,
      id,
      name: metadata.name ?? requiredString(record, 'name', label),
      summary: metadata.summary ?? optionalString(record, 'summary', label) ?? '',
      description: metadata.description ?? optionalString(record, 'description', label) ?? '',
      version: metadata.version ?? version,
      channel: optionalString(record, 'channel', label) === 'prerelease' ? 'prerelease' : 'stable',
      platform: optionalString(record, 'platform', label) ?? (options.platform ?? targetTriple()),
      asset: { name: assetName, size: actualSize, sha256: actualDigest, url: null, relative: assetRelative },
      manifest: metadata.manifest,
      sourceSha: metadata.source_sha,
      publishedAt: optionalString(record, 'published_at', label),
      publisher: metadata.publisher ?? optionalString(record, 'publisher', label),
      signature: metadata.signature,
      knownLimitations: metadata.known_limitations,
      risk: metadata.risk,
      browserUrl: optionalString(record, 'browser_url', label),
      now: options.now().toISOString(),
    })
  } catch (error) {
    warnings.push(error instanceof Error ? error.message : String(error))
    return null
  }
}

/** Discover one directory source from its `index.json`. */
async function discoverDirectory(source: MarketSourceConfig, options: DiscoveryOptions, warnings: string[]): Promise<MarketEntry[]> {
  if (source.path === null) return []
  const indexPath = join(source.path, 'index.json')
  const raw = await readJson<Record<string, unknown>>(indexPath)
  if (raw === undefined) throw new MarketError(MARKET_ERROR.refreshFailed, `directory source ${source.id} has no index.json`)
  if (raw.schema !== 'marqdo.mqdh.market.directory' || raw.schema_version !== 1) {
    throw new MarketError(MARKET_ERROR.refreshFailed, `directory source ${source.id} has an unsupported index schema`)
  }
  const entries = raw.entries
  if (!Array.isArray(entries)) throw new MarketError(MARKET_ERROR.refreshFailed, `directory source ${source.id} entries must be an array`)
  const discovered: MarketEntry[] = []
  const seen = new Set<string>()
  for (const [index, value] of entries.entries()) {
    const entry = await directoryEntry(source, value, index, options, warnings)
    if (entry === null) continue
    if (seen.has(entry.key)) {
      throw new MarketError(MARKET_ERROR.configInvalid, `directory source ${source.id} has duplicate entry ${entry.key}`)
    }
    seen.add(entry.key)
    discovered.push(entry)
  }
  return discovered
}

/**
 * Discover every entry for one configured source.
 *
 * A source-level transport/configuration failure throws; per-entry problems are
 * returned as warnings so one bad release cannot hide the rest of a source.
 * @param source - validated source configuration.
 * @param network - shared egress client.
 * @param options - platform, offline mode and clock.
 * @returns discovered entries and non-fatal warnings.
 */
export async function discoverSource(
  source: MarketSourceConfig,
  network: EgressClient,
  options: DiscoveryOptions,
): Promise<SourceDiscovery> {
  if (source.kind === 'directory') {
    const warnings: string[] = []
    return { entries: await discoverDirectory(source, options, warnings), warnings }
  }
  if (options.offline) {
    throw new MarketError(MARKET_ERROR.refreshFailed, `offline mode skips Gitea source ${source.id}`)
  }
  const { repositories, warnings } = await giteaRepositories(source, network)
  const entries: MarketEntry[] = []
  for (const repository of repositories) {
    const entry = await giteaEntry(source, repository, network, options, warnings)
    if (entry !== null) entries.push(entry)
  }
  return { entries, warnings: warnings.slice(0, 20) }
}
