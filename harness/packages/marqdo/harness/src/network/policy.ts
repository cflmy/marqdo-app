/**
 * Outbound network policy for every MQDH-owned request.
 *
 * The product has one egress contract: a request names a closed-set `purpose`
 * and a URL; the policy decides whether the destination is admissible and why.
 * The model never supplies a URL to this API, private/link-local/metadata
 * destinations are refused by default, and the release authority plus mirrors
 * are the only destinations admitted without explicit user configuration.
 *
 * @module @marqdo/mqdh-harness/network/policy
 */

import { isIP } from 'node:net'
import { readJson } from '../core/fsx.ts'
import type { MdhLayout } from '../core/home.ts'

/** Closed set of reasons MQDH itself opens a connection. */
export const NETWORK_PURPOSES = [
  'release',
  'update',
  'issue',
  'market',
  'bootstrap',
  'model',
  'knowledge-embedding',
] as const

/** One admissible purpose. */
export type NetworkPurpose = (typeof NETWORK_PURPOSES)[number]

/** Denial codes returned by {@link classifyUrl}. */
export type NetworkDenialCode =
  | 'allowed'
  | 'invalid_url'
  | 'scheme_denied'
  | 'userinfo_denied'
  | 'purpose_unknown'
  | 'host_denied'
  | 'loopback_denied'
  | 'private_address_denied'
  | 'metadata_address_denied'
  | 'offline_denied'

/** One classification result; denials are values, not exceptions. */
export interface UrlClassification {
  readonly allowed: boolean
  readonly code: NetworkDenialCode
  readonly reason: string
  readonly purpose: NetworkPurpose
  readonly scheme: string
  /** Normalized `host` or `host:port` authority. */
  readonly authority: string
  /** Host without brackets. */
  readonly host: string
  readonly port: number
  /** Whether the configured mirror (not the primary authority) was selected. */
  readonly mirror: boolean
}

/** Proxy configuration. Credentials are read from the proxy URL and never logged. */
export interface ProxyConfig {
  readonly http: string | null
  readonly https: string | null
  readonly noProxy: readonly string[]
}

/** Validated egress configuration. */
export interface NetworkConfig {
  /** Refuse every non-local request. */
  readonly offline: boolean
  /** Primary release authority, e.g. `https://git.cflmy.cn`. */
  readonly releaseAuthority: string
  /** Gitea API root used for issue submission. */
  readonly issueEndpoint: string
  /** Extra authorities the user explicitly admitted for any purpose. */
  readonly allowedHosts: readonly string[]
  /** Loopback `host:port` authorities admitted over plain HTTP. */
  readonly allowLoopback: readonly string[]
  /** Private/loopback `host:port` authorities admitted for configured services. */
  readonly allowPrivate: readonly string[]
  /** Per-purpose mirrors. A mirror must serve bytes matching the primary digest. */
  readonly mirrors: Readonly<Partial<Record<NetworkPurpose, string>>>
  /** Proxy settings. */
  readonly proxy: ProxyConfig
  /** CA bundle path; certificate verification itself cannot be disabled. */
  readonly caFile: string | null
  /** Redirects followed per request. */
  readonly maxRedirects: number
  /** Default whole-request timeout. */
  readonly timeoutMs: number
  /** Default response cap in bytes. */
  readonly maxBytes: number
  /** Whether local audit records are written. */
  readonly audit: boolean
}

/** Network configuration file schema. */
export const NETWORK_CONFIG_SCHEMA = 'marqdo.mqdh.network'

/** Default configuration; every default is the documented production value. */
export const DEFAULT_AUTHORITY = 'https://git.cflmy.cn'

/** Official public release hosts admitted alongside the default release authority. */
export const PUBLIC_RELEASE_HOSTS = [
  'marqdo.com',
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'gitee.com',
  'foruda.gitee.com',
  's3.cflmy.cn',
] as const

/** Gitea API root under the default authority. */
export const DEFAULT_ISSUE_ENDPOINT = `${DEFAULT_AUTHORITY}/api/v1`

/** Default response/request bounds. */
export const DEFAULT_TIMEOUT_MS = 120_000
/** Default maximum response size. */
export const DEFAULT_MAX_BYTES = 512 * 1024 * 1024
/** Maximum redirects followed by one request. */
export const DEFAULT_MAX_REDIRECTS = 3

/** Build the production default configuration. */
export function defaultNetworkConfig(): NetworkConfig {
  return {
    offline: false,
    releaseAuthority: DEFAULT_AUTHORITY,
    issueEndpoint: DEFAULT_ISSUE_ENDPOINT,
    allowedHosts: [],
    allowLoopback: [],
    allowPrivate: [],
    mirrors: {},
    proxy: { http: null, https: null, noProxy: [] },
    caFile: null,
    maxRedirects: DEFAULT_MAX_REDIRECTS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxBytes: DEFAULT_MAX_BYTES,
    audit: true,
  }
}

/** Configuration file validation failure. */
export class NetworkConfigError extends Error {
  override name = 'NetworkConfigError'
}

/** Normalize one authority or URL entry to `host` / `host:port`. */
export function normalizeAuthority(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '') throw new NetworkConfigError('empty authority')
  let url: URL
  try {
    url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  } catch {
    throw new NetworkConfigError(`invalid authority: ${value}`)
  }
  if (url.username !== '' || url.password !== '') throw new NetworkConfigError('authorities must not contain credentials')
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new NetworkConfigError(`authority must not contain a path: ${value}`)
  }
  const host = url.hostname.toLowerCase()
  return url.port === '' ? host : `${host}:${url.port}`
}

/** Strip IPv6 brackets. */
function bareHost(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname.toLowerCase()
}

/** Whether a host literal is loopback. */
export function isLoopbackHost(host: string): boolean {
  const bare = bareHost(host)
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true
  if (bare === '::1') return true
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare)
  if (mapped?.[1] !== undefined) return isLoopbackHost(mapped[1])
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare)
}

/** IPv4 private/reserved ranges that are never admissible by default. */
function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(part => Number.parseInt(part, 10))
  const [a, b] = parts
  if (a === undefined || b === undefined) return true
  if (a === 10) return true
  if (a === 127) return true
  if (a === 0) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

/**
 * Whether a resolved IP belongs to a local TUN Fake-IP pool (`198.18.0.0/15`
 * RFC 2544 or `fc00::/18`, used by Clash/Mihomo/sing-box/Surge TUN mode).
 *
 * Never matches real LAN (`10/8`, `172.16/12`, `192.168/16`, `fd00::/8`),
 * loopback (`127/8`, `::1`), CGNAT (`100.64/10`), or cloud metadata
 * (`169.254/16`, `100.100.100.200`, `fd00:ec2::254`). Literal IP URLs in these
 * ranges remain refused by {@link classifyUrl}; this exemption applies only
 * when an admitted HTTPS domain name resolves through a local TUN DNS stub
 * with full TLS certificate & hostname verification.
 */
export function isFakeIpTunnelAddress(address: string): boolean {
  const bare = bareHost(address)
  if (isIP(bare) === 4) {
    const [a, b] = bare.split('.').map(part => Number.parseInt(part, 10))
    return a === 198 && (b === 18 || b === 19)
  }
  if (isIP(bare) === 6) {
    const lower = bare.toLowerCase()
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
    if (mapped?.[1] !== undefined) return isFakeIpTunnelAddress(mapped[1])
    // Strict `fc00::/18` (first hextet `fc00` and second hextet `0x0000..0x3fff`,
    // excluding `fd00::/8` ULA LANs).
    const first = lower.split(':')[0] ?? ''
    if (first === 'fc00') {
      const rest = lower.slice(first.length)
      if (rest.startsWith('::')) return true
      const second = lower.split(':')[1] ?? ''
      const value = Number.parseInt(second, 16)
      return !Number.isNaN(value) && value >= 0 && value <= 0x3fff
    }
  }
  return false
}

/** Whether a host literal or resolved address is private/loopback/link-local. */
export function isPrivateAddress(host: string): boolean {
  const bare = bareHost(host)
  if (isLoopbackHost(bare)) return true
  if (isIP(bare) === 4) return isPrivateIpv4(bare)
  if (isIP(bare) === 6) {
    const lower = bare.toLowerCase()
    if (lower === '::') return true
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true
    if (lower.startsWith('ff')) return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
    if (mapped?.[1] !== undefined) return isPrivateIpv4(mapped[1])
  }
  return false
}

/** Cloud metadata endpoints refused with their own code. */
export function isMetadataAddress(host: string): boolean {
  const bare = bareHost(host)
  return bare === '169.254.169.254' || bare === 'fd00:ec2::254' || bare === '100.100.100.200'
}

/** Authority of a parsed URL, normalized. */
export function authorityOf(url: URL): string {
  const host = url.hostname.toLowerCase()
  return url.port === '' ? host : `${host}:${url.port}`
}

/** Effective URL after applying the configured mirror for a purpose. */
export function applyMirror(url: URL, purpose: NetworkPurpose, config: NetworkConfig): { url: URL; mirror: boolean } {
  const base = config.mirrors[purpose]
  if (base === undefined) return { url, mirror: false }
  const primary = normalizeAuthority(config.releaseAuthority)
  if (authorityOf(url) !== primary) return { url, mirror: false }
  const mirrorBase = base.endsWith('/') ? base : `${base}/`
  const target = new URL(url.pathname.replace(/^\//, ''), mirrorBase)
  target.search = url.search
  return { url: target, mirror: true }
}

/** Authorities admitted for one purpose before user additions. */
export function purposeAuthorities(purpose: NetworkPurpose, config: NetworkConfig): string[] {
  const release = normalizeAuthority(config.releaseAuthority)
  const issue = authorityOf(new URL(config.issueEndpoint))
  const mirror = config.mirrors[purpose] ? [normalizeAuthority(config.mirrors[purpose] ?? '')] : []
  const isDefaultAuthority = release === normalizeAuthority(DEFAULT_AUTHORITY)
  switch (purpose) {
    case 'release':
    case 'bootstrap':
    case 'update':
      return isDefaultAuthority ? [release, ...PUBLIC_RELEASE_HOSTS, ...mirror] : [release, ...mirror]
    case 'issue':
      return [issue, ...mirror]
    case 'market':
      // A market URL comes only from user-owned market.json; public HTTPS is
      // admitted here and private/loopback targets still need an explicit
      // allow_private/allow_loopback entry.
      return []
    case 'model':
    case 'knowledge-embedding':
      return mirror
    default:
      return []
  }
}

/** Classify one URL for one purpose. Pure; no network access. */
export function classifyUrl(url: URL, purpose: NetworkPurpose, config: NetworkConfig): UrlClassification {
  const authority = authorityOf(url)
  const host = bareHost(url.hostname)
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port)
  const base = { purpose, scheme: url.protocol.replace(':', ''), authority, host, port }
  const deny = (code: NetworkDenialCode, reason: string): UrlClassification => ({
    ...base, allowed: false, code, reason, mirror: false,
  })
  if (!(NETWORK_PURPOSES as readonly string[]).includes(purpose)) return deny('purpose_unknown', `unknown purpose: ${purpose}`)
  if (url.username !== '' || url.password !== '') return deny('userinfo_denied', 'URLs must not carry credentials')
  const allowed = new Set([
    ...purposeAuthorities(purpose, config),
    ...config.allowedHosts,
    ...config.allowLoopback,
    ...config.allowPrivate,
  ])
  const loopback = config.allowLoopback.includes(authority)
  const privateAllowed = config.allowPrivate.includes(authority)
  const isLocal = isLoopbackHost(host) || isPrivateAddress(host)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return deny('scheme_denied', `scheme ${url.protocol} is not allowed; use https`)
  }
  if (url.protocol === 'http:' && !loopback && !privateAllowed) {
    return deny('scheme_denied', 'plain HTTP is allowed only for an explicit loopback/private authority')
  }
  if (config.offline && !isLocal) {
    return deny('offline_denied', 'offline mode refuses non-local destinations')
  }
  if (isMetadataAddress(host) && !privateAllowed) {
    return deny('metadata_address_denied', 'cloud metadata destinations are refused')
  }
  if (isLocal && !loopback && !privateAllowed) {
    return deny('private_address_denied', `private destination ${authority} is not explicitly allowed`)
  }
  if (!allowed.has(authority)) {
    if (purpose === 'market' && url.protocol === 'https:' && !isLocal) {
      return {
        ...base,
        allowed: true,
        code: 'allowed',
        reason: 'public HTTPS market source from user configuration',
        mirror: false,
      }
    }
    return deny('host_denied', `${authority} is not an allowed ${purpose} destination`)
  }
  return {
    ...base,
    allowed: true,
    code: 'allowed',
    reason: 'allowed',
    mirror: config.mirrors[purpose] !== undefined && authorityOf(url) === normalizeAuthority(config.mirrors[purpose] ?? ''),
  }
}

/** Validate one allowlist entry list. */
function stringArray(value: unknown, label: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
    throw new NetworkConfigError(`${label} must be a string array`)
  }
  return value.map(entry => normalizeAuthority(entry))
}

/** Validate mirrors. */
function readMirrors(value: unknown): Partial<Record<NetworkPurpose, string>> {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new NetworkConfigError('mirrors must be an object')
  const result: Partial<Record<NetworkPurpose, string>> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (!(NETWORK_PURPOSES as readonly string[]).includes(key)) throw new NetworkConfigError(`unknown mirror purpose: ${key}`)
    if (typeof entry !== 'string') throw new NetworkConfigError(`mirror ${key} must be a string URL`)
    const url = new URL(entry)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new NetworkConfigError(`mirror ${key} must be http(s)`)
    if (url.username !== '' || url.password !== '') throw new NetworkConfigError(`mirror ${key} must not contain credentials`)
    result[key as NetworkPurpose] = url.toString().replace(/\/$/, '')
  }
  return result
}

/** Reject unknown configuration keys so a typo cannot silently weaken policy. */
function assertKeys(record: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new NetworkConfigError(`unknown ${label} key: ${key}`)
  }
}

/** Read and validate the optional user configuration file. */
export async function readNetworkConfigFile(path: string): Promise<Partial<NetworkConfig>> {
  const raw = await readJson<Record<string, unknown>>(path)
  if (raw === undefined) return {}
  assertKeys(raw, [
    'schema', 'schema_version', 'offline', 'release_authority', 'issue_endpoint', 'allowed_hosts',
    'allow_loopback', 'allow_private', 'mirrors', 'proxy', 'ca_file', 'max_redirects', 'timeout_ms',
    'max_bytes', 'audit',
  ], 'network config')
  if (raw.schema !== NETWORK_CONFIG_SCHEMA || raw.schema_version !== 1) {
    throw new NetworkConfigError(`unsupported network config schema: ${String(raw.schema)} v${String(raw.schema_version)}`)
  }
  const partial: {
    offline?: boolean
    releaseAuthority?: string
    issueEndpoint?: string
    allowedHosts?: string[]
    allowLoopback?: string[]
    allowPrivate?: string[]
    mirrors?: Partial<Record<NetworkPurpose, string>>
    proxy?: ProxyConfig
    caFile?: string | null
    maxRedirects?: number
    timeoutMs?: number
    maxBytes?: number
    audit?: boolean
  } = {}
  if (raw.offline !== undefined) {
    if (typeof raw.offline !== 'boolean') throw new NetworkConfigError('offline must be a boolean')
    partial.offline = raw.offline
  }
  for (const [key, field] of [['release_authority', 'releaseAuthority'], ['issue_endpoint', 'issueEndpoint']] as const) {
    const value = raw[key]
    if (value === undefined) continue
    if (typeof value !== 'string') throw new NetworkConfigError(`${key} must be a string URL`)
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new NetworkConfigError(`${key} must be http(s)`)
    if (url.username !== '' || url.password !== '') throw new NetworkConfigError(`${key} must not contain credentials`)
    if (field === 'releaseAuthority') partial.releaseAuthority = url.toString().replace(/\/$/, '')
    else partial.issueEndpoint = url.toString().replace(/\/$/, '')
  }
  partial.allowedHosts = stringArray(raw.allowed_hosts, 'allowed_hosts')
  partial.allowLoopback = stringArray(raw.allow_loopback, 'allow_loopback')
  partial.allowPrivate = stringArray(raw.allow_private, 'allow_private')
  partial.mirrors = readMirrors(raw.mirrors)
  if (raw.proxy !== undefined) {
    if (typeof raw.proxy !== 'object' || raw.proxy === null || Array.isArray(raw.proxy)) {
      throw new NetworkConfigError('proxy must be an object')
    }
    const proxy = raw.proxy as Record<string, unknown>
    assertKeys(proxy, ['http', 'https', 'no_proxy'], 'proxy')
    partial.proxy = {
      http: typeof proxy.http === 'string' ? proxy.http : null,
      https: typeof proxy.https === 'string' ? proxy.https : null,
      noProxy: Array.isArray(proxy.no_proxy) && proxy.no_proxy.every(item => typeof item === 'string')
        ? proxy.no_proxy as string[]
        : [],
    }
  }
  if (raw.ca_file !== undefined) {
    if (raw.ca_file !== null && typeof raw.ca_file !== 'string') throw new NetworkConfigError('ca_file must be a string or null')
    partial.caFile = raw.ca_file as string | null
  }
  for (const [key, field, min] of [
    ['max_redirects', 'maxRedirects', 0],
    ['timeout_ms', 'timeoutMs', 1000],
    ['max_bytes', 'maxBytes', 1024],
  ] as const) {
    const value = raw[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
      throw new NetworkConfigError(`${key} must be an integer >= ${min}`)
    }
    if (field === 'maxRedirects') partial.maxRedirects = value
    else if (field === 'timeoutMs') partial.timeoutMs = value
    else partial.maxBytes = value
  }
  if (raw.audit !== undefined) {
    if (typeof raw.audit !== 'boolean') throw new NetworkConfigError('audit must be a boolean')
    partial.audit = raw.audit
  }
  return partial
}

/** Environment overrides applied on top of the file. */
export interface NetworkEnvironment {
  readonly MQDH_OFFLINE?: string | undefined
  readonly MQDH_PROXY?: string | undefined
  readonly HTTPS_PROXY?: string | undefined
  readonly https_proxy?: string | undefined
  readonly HTTP_PROXY?: string | undefined
  readonly http_proxy?: string | undefined
  readonly NO_PROXY?: string | undefined
  readonly no_proxy?: string | undefined
  readonly MQDH_CA_FILE?: string | undefined
  readonly MQDH_RELEASE_AUTHORITY?: string | undefined
  readonly MQDH_ISSUE_ENDPOINT?: string | undefined
}

/** Whether an env flag reads as enabled. */
function flag(value: string | undefined): boolean {
  return value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}

/** Build the effective configuration from file + environment. */
export async function loadNetworkConfig(layout: MdhLayout, env: NetworkEnvironment = process.env): Promise<NetworkConfig> {
  const partial = await readNetworkConfigFile(`${layout.config}/network.json`)
  const defaults = defaultNetworkConfig()
  const proxyHttps = env.MQDH_PROXY?.trim() || env.HTTPS_PROXY?.trim() || env.https_proxy?.trim()
    || partial.proxy?.https || defaults.proxy.https
  const proxyHttp = env.MQDH_PROXY?.trim() || env.HTTP_PROXY?.trim() || env.http_proxy?.trim()
    || partial.proxy?.http || defaults.proxy.http
  const noProxyRaw = env.NO_PROXY ?? env.no_proxy
  const noProxy = noProxyRaw !== undefined
    ? noProxyRaw.split(',').map(entry => entry.trim()).filter(entry => entry !== '')
    : partial.proxy?.noProxy ?? defaults.proxy.noProxy
  const releaseAuthority = env.MQDH_RELEASE_AUTHORITY?.trim() || partial.releaseAuthority || defaults.releaseAuthority
  const issueEndpoint = env.MQDH_ISSUE_ENDPOINT?.trim() || partial.issueEndpoint || defaults.issueEndpoint
  const config: NetworkConfig = {
    ...defaults,
    ...partial,
    offline: flag(env.MQDH_OFFLINE) || partial.offline === true,
    releaseAuthority,
    issueEndpoint,
    proxy: { http: proxyHttp ?? null, https: proxyHttps ?? null, noProxy },
    caFile: env.MQDH_CA_FILE?.trim() || partial.caFile || null,
  }
  // Fail at load, not on first request.
  for (const entry of [...config.allowedHosts, ...config.allowLoopback, ...config.allowPrivate]) normalizeAuthority(entry)
  normalizeAuthority(config.releaseAuthority)
  const parsedIssueEndpoint = new URL(config.issueEndpoint)
  if (parsedIssueEndpoint.protocol !== 'https:' && parsedIssueEndpoint.protocol !== 'http:') {
    throw new NetworkConfigError('issue_endpoint must be http(s)')
  }
  if (parsedIssueEndpoint.username !== '' || parsedIssueEndpoint.password !== '') {
    throw new NetworkConfigError('issue_endpoint must not contain credentials')
  }
  return config
}

/** Whether a URL bypasses the configured proxy per NO_PROXY. */
export function bypassProxy(url: URL, noProxy: readonly string[]): boolean {
  const host = bareHost(url.hostname)
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port
  for (const entry of noProxy) {
    const value = entry.trim().toLowerCase()
    if (value === '') continue
    if (value === '*') return true
    const colon = value.indexOf(':')
    const isHostPort = colon !== -1 && colon === value.lastIndexOf(':')
    const rawHost = isHostPort ? value.slice(0, colon) : value
    const rawPort = isHostPort ? value.slice(colon + 1) : ''
    if (rawPort !== '' && rawPort !== port) continue
    if (host === rawHost || host.endsWith(`.${rawHost.replace(/^\./, '')}`)) return true
  }
  return false
}
