/**
 * User market source configuration.
 *
 * `MQDH_HOME/config/market.json` is user-owned (0600). It is the only place a
 * market source is declared; the product source tree contains no owner,
 * repository or entry list. Every refresh re-reads this file, so adding or
 * removing a source does not require restarting MQDH.
 *
 * @module @marqdo/mqdh-harness/market/config
 */

import { isAbsolute, resolve } from 'node:path'
import { readJson, writeJsonAtomic } from '../core/fsx.ts'
import { AUTHORITY_OWNER } from '../release/gitea.ts'
import {
  optionalBoolean, optionalInteger, optionalString, recordOf, rejectUnknownKeys,
  requiredString, stringList,
} from './contract.ts'
import { MARKET_ERROR, MarketError } from './errors.ts'

/** Configuration schema identifier. */
export const MARKET_CONFIG_SCHEMA = 'marqdo.mqdh.market'

/** Default cache lifetime for an explicit listing read. */
export const DEFAULT_MARKET_CACHE_TTL_MS = 300_000

/** Repository topics that make an official repository discoverable. */
export const DEFAULT_MARKET_TOPICS = ['marqdo-ext', 'marqdo-tool'] as const

/** One configured source. */
export interface MarketSourceConfig {
  readonly id: string
  readonly kind: 'gitea' | 'github' | 'gitee' | 'directory'
  readonly label: string
  /** Gitea base authority; ignored by a directory source. */
  readonly base: string | null
  /** Repository owners admitted for a Gitea source. */
  readonly owners: readonly string[]
  /** Repository topics used to discover repositories. */
  readonly topics: readonly string[]
  /** Explicit `owner/repo` entries; discovery still reads their releases. */
  readonly repositories: readonly string[]
  /** Absolute directory containing `index.json` and assets. */
  readonly path: string | null
  /** Kind used for explicit repositories without a market topic. */
  readonly default_kind: 'ext' | 'tool' | null
}

/** Validated market configuration. */
export interface MarketConfig {
  readonly schema: typeof MARKET_CONFIG_SCHEMA
  readonly schema_version: 1
  readonly sources: readonly MarketSourceConfig[]
  readonly cache_ttl_ms: number
  readonly offline: boolean
}

/** Source id syntax also used in capability directory names. */
const SOURCE_ID = /^[a-z][a-z0-9-]{0,31}$/

/** Validate one source id. */
function sourceId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SOURCE_ID.test(value)) {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.id must match ${SOURCE_ID}`)
  }
  return value
}

/** Normalize a Gitea base authority without a trailing path. */
function normalizeBase(value: string, label: string, allowPath = false): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.base is not a URL`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.base must be http(s)`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.base must not contain credentials`)
  }
  if ((!allowPath && url.pathname !== '/') || url.search !== '' || url.hash !== '') {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.base must be an authority${allowPath ? ' (path allowed)' : ' without a path'}`)
  }
  return url.toString().replace(/\/$/, '')
}

/**
 * Parse and validate one source object from a market configuration or a Web request.
 * @param value - raw source object.
 * @param label - diagnostic path for validation errors.
 * @returns the validated source.
 */
export function parseSourceConfig(value: unknown, label = 'market source'): MarketSourceConfig {
  return parseSource(value, label)
}

/** Parse one source object. */
function parseSource(value: unknown, index: number | string): MarketSourceConfig {
  const label = typeof index === 'string' ? index : `market.sources[${index}]`
  const record = recordOf(value)
  if (record === undefined) throw new MarketError(MARKET_ERROR.configInvalid, `${label} must be an object`)
  rejectUnknownKeys(record, [
    'id', 'kind', 'label', 'base', 'owners', 'topics', 'repositories', 'path', 'default_kind', 'enabled',
  ], label)
  const enabled = optionalBoolean(record, 'enabled', label)
  if (enabled === false) {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.enabled=false must be removed, not configured`)
  }
  const id = sourceId(record.id, label)
  const kind = requiredString(record, 'kind', label)
  if (kind !== 'gitea' && kind !== 'github' && kind !== 'gitee' && kind !== 'directory') {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.kind must be gitea, github, gitee or directory`)
  }
  const display = optionalString(record, 'label', label)?.trim() || id
  const owners = stringList(record, 'owners', label)
  const topics = stringList(record, 'topics', label)
  const repositories = stringList(record, 'repositories', label)
  for (const repository of repositories) {
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository)) {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label}.repositories entry is not owner/repo: ${repository}`)
    }
  }
  const defaultKind = optionalString(record, 'default_kind', label)
  if (defaultKind !== null && defaultKind !== 'ext' && defaultKind !== 'tool') {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.default_kind must be ext or tool`)
  }
  if (kind === 'gitea' || kind === 'github' || kind === 'gitee') {
    const fallback = kind === 'github' ? 'https://api.github.com' : kind === 'gitee' ? 'https://gitee.com/api/v5' : null
    const configured = optionalString(record, 'base', label)
    if (kind === 'github' && configured !== null && configured !== 'https://api.github.com' && configured !== 'https://api.github.com/') {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label}.base must be https://api.github.com for a github source`)
    }
    if (kind === 'gitee' && configured !== null && configured !== 'https://gitee.com/api/v5' && configured !== 'https://gitee.com/api/v5/') {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label}.base must be https://gitee.com/api/v5 for a gitee source`)
    }
    if (kind === 'gitea' && configured === null) {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label}.base is required for a gitea source; the internal Gitea is never a default`)
    }
    const baseValue = configured ?? fallback
    if (baseValue === null) throw new MarketError(MARKET_ERROR.configInvalid, `${label}.base is required`)
    const base = normalizeBase(baseValue, label, kind !== 'gitea')
    if (owners.length === 0 && topics.length === 0 && repositories.length === 0) {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label} needs owners, topics or repositories`)
    }
    if (record.path !== undefined && record.path !== null) {
      throw new MarketError(MARKET_ERROR.configInvalid, `${label}.path is only valid for a directory source`)
    }
    return { id, kind, label: display, base, owners, topics, repositories, path: null, default_kind: defaultKind }
  }
  const directory = optionalString(record, 'path', label)
  if (directory === null || !isAbsolute(directory)) {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label}.path must be an absolute directory`)
  }
  if (owners.length > 0 || topics.length > 0 || repositories.length > 0) {
    throw new MarketError(MARKET_ERROR.configInvalid, `${label} is a directory source and cannot name repositories`)
  }
  return {
    id, kind, label: display, base: null, owners: [], topics: [], repositories: [],
    path: resolve(directory), default_kind: defaultKind,
  }
}

/**
 * Build the default source list.
 *
 * The internal Gitea is deliberately absent: it requires authentication for
 * every API call and is not a distribution source. Public GitHub is the first
 * default; additional public sources are added to this list, not appended to
 * one proprietary host.
 */
export function defaultMarketSources(_releaseAuthority: string): MarketSourceConfig[] {
  return [
    {
      id: 'github',
      kind: 'github',
      label: 'GitHub',
      base: 'https://api.github.com',
      owners: [AUTHORITY_OWNER],
      topics: [...DEFAULT_MARKET_TOPICS],
      repositories: [],
      path: null,
      default_kind: null,
    },
    {
      id: 'gitee',
      kind: 'gitee',
      label: 'Gitee',
      base: 'https://gitee.com/api/v5',
      owners: [AUTHORITY_OWNER],
      topics: [],
      repositories: [],
      path: null,
      default_kind: null,
    },
  ]
}

/** Default configuration used when no user file exists. */
export function defaultMarketConfig(releaseAuthority: string): MarketConfig {
  return {
    schema: MARKET_CONFIG_SCHEMA,
    schema_version: 1,
    sources: defaultMarketSources(releaseAuthority),
    cache_ttl_ms: DEFAULT_MARKET_CACHE_TTL_MS,
    offline: false,
  }
}

/** Parse one market configuration file. */
export function parseMarketConfig(value: unknown): MarketConfig {
  const record = recordOf(value)
  if (record === undefined) throw new MarketError(MARKET_ERROR.configInvalid, 'market configuration must be an object')
  rejectUnknownKeys(record, ['schema', 'schema_version', 'sources', 'cache_ttl_ms', 'offline'], 'market configuration')
  if (record.schema !== MARKET_CONFIG_SCHEMA || record.schema_version !== 1) {
    throw new MarketError(MARKET_ERROR.configInvalid, 'unsupported market configuration schema')
  }
  const rawSources = record.sources
  if (!Array.isArray(rawSources)) throw new MarketError(MARKET_ERROR.configInvalid, 'market.sources must be an array')
  const sources = rawSources.map((source, index) => parseSource(source, index))
  const seen = new Set<string>()
  for (const source of sources) {
    if (seen.has(source.id)) throw new MarketError(MARKET_ERROR.sourceDuplicate, `duplicate market source id: ${source.id}`)
    seen.add(source.id)
  }
  const ttl = optionalInteger(record, 'cache_ttl_ms', 'market configuration', 0) ?? DEFAULT_MARKET_CACHE_TTL_MS
  const offline = optionalBoolean(record, 'offline', 'market configuration') === true
  if (sources.length === 0) {
    return { schema: MARKET_CONFIG_SCHEMA, schema_version: 1, sources, cache_ttl_ms: ttl, offline }
  }
  return { schema: MARKET_CONFIG_SCHEMA, schema_version: 1, sources, cache_ttl_ms: ttl, offline }
}

/** Read the effective market configuration, falling back to public defaults. */
export async function readMarketConfig(path: string, releaseAuthority: string): Promise<MarketConfig> {
  const raw = await readJson<Record<string, unknown>>(path)
  if (raw === undefined) return defaultMarketConfig(releaseAuthority)
  const parsed = parseMarketConfig(raw)
  // Older defaults and hand-written configs can still name the internal Gitea.
  // It is not a public distribution source (its API requires authentication),
  // so migrate those entries to the public GitHub source instead of failing or
  // leaving the market permanently stale.
  const internal = (source: MarketSourceConfig): boolean => {
    if (source.kind !== 'gitea' || source.base === null) return false
    try { return new URL(source.base).hostname === 'git.cflmy.cn' } catch { return false }
  }
  if (!parsed.sources.some(internal)) return parsed
  const kept = parsed.sources.filter(source => !internal(source))
  for (const fallback of defaultMarketSources(releaseAuthority)) {
    if (!kept.some(source => source.id === fallback.id)) kept.push(fallback)
  }
  return { ...parsed, sources: kept }
}

/** Serialize a configuration for the private file. */
export function serializeMarketConfig(config: MarketConfig): Record<string, unknown> {
  return {
    schema: config.schema,
    schema_version: 1,
    sources: config.sources.map(source => ({
      id: source.id,
      kind: source.kind,
      label: source.label,
      ...(source.kind === 'gitea' || source.kind === 'github' || source.kind === 'gitee'
        ? {
          base: source.base,
          owners: [...source.owners],
          topics: [...source.topics],
          repositories: [...source.repositories],
          ...(source.default_kind === null ? {} : { default_kind: source.default_kind }),
        }
        : { path: source.path }),
    })),
    cache_ttl_ms: config.cache_ttl_ms,
    offline: config.offline,
  }
}

/** Write the configuration atomically with owner-only permissions. */
export async function writeMarketConfig(path: string, config: MarketConfig): Promise<void> {
  await writeJsonAtomic(path, serializeMarketConfig(config), 0o600)
}
