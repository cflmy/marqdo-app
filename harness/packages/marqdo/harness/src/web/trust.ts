/**
 * Same-origin fence for the `/mqdh` API.
 *
 * The DSH web server already applies its own browser-trust policy to `/api`.
 * This module applies the equivalent Host/Origin policy to the product routes:
 * a request must address loopback, the configured bind literal or an explicit
 * trusted authority, and a browser Origin must equal that Host.
 *
 * @module @marqdo/mqdh-harness/web/trust
 */

/** Parse `host[:port]` (including bracketed IPv6) into host and port. */
function parseAuthority(value: string): { host: string; port: string } | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']')
    if (close === -1) return undefined
    const host = trimmed.slice(1, close)
    const rest = trimmed.slice(close + 1)
    if (rest !== '' && !rest.startsWith(':')) return undefined
    return { host: host.toLowerCase(), port: rest.slice(1) }
  }
  const lastColon = trimmed.lastIndexOf(':')
  if (lastColon !== -1 && trimmed.indexOf(':') === lastColon) {
    return { host: trimmed.slice(0, lastColon).toLowerCase(), port: trimmed.slice(lastColon + 1) }
  }
  return { host: trimmed.toLowerCase(), port: '' }
}

/** Whether a Host header names a loopback authority. */
export function isLoopbackAuthority(value: string): boolean {
  const parsed = parseAuthority(value)
  if (!parsed) return false
  if (parsed.host === 'localhost') return true
  return isLoopbackIp(parsed.host)
}

/** Whether a concrete IP literal (IPv4, IPv6, or IPv4-mapped IPv6) is loopback. */
export function isLoopbackIp(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === '') return false
  const bare = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  const zoneAt = bare.indexOf('%')
  const address = zoneAt === -1 ? bare : bare.slice(0, zoneAt)
  if (address === '::1' || address === '0:0:0:0:0:0:0:1') return true
  if (address === '0.0.0.0' || address === '::') return false
  const mapped = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(mapped)
  if (!match) return false
  return match.slice(1).every(part => Number(part) <= 255)
}

/** Minimal request facts passed by `connection.authentication` providers. */
export interface LoopbackAuthRequest {
  readonly headers: Headers | Readonly<Record<string, string | string[] | undefined>>
  readonly socket?: { readonly remoteAddress?: string | undefined } | undefined
}

/** Proxy forwarding headers that disqualify direct loopback admission. */
const PROXY_FORWARD_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip'] as const

/** Read one case-insensitive header value from Fetch or Node HTTP headers. */
function readHeader(
  headers: LoopbackAuthRequest['headers'],
  name: string,
): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const direct = headers[name] ?? headers[name.toLowerCase()]
  if (typeof direct === 'string') return direct
  if (Array.isArray(direct)) return direct.join(', ')
  return undefined
}

/**
 * Whether a request is a direct, same-origin local loopback request eligible to
 * enter the local single-user shell without a remote-pairing token prompt.
 *
 * Refuses non-loopback listener bindings, non-loopback `Host` headers, any
 * reverse-proxy forwarding header, non-loopback socket peers, `cross-site`
 * requests, mismatched `Origin` headers, and explicit opt-out via
 * `MQDH_REQUIRE_LOOPBACK_TOKEN=1`.
 */
export function isDirectLoopbackRequest(
  request: LoopbackAuthRequest,
  bindHost: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env.MQDH_REQUIRE_LOOPBACK_TOKEN?.trim() === '1') return false
  if (bindHost === undefined) return false
  const bindTrimmed = bindHost.trim().toLowerCase()
  if (bindTrimmed !== 'localhost' && !isLoopbackIp(bindTrimmed)) return false
  for (const name of PROXY_FORWARD_HEADERS) {
    const value = readHeader(request.headers, name)
    if (value !== undefined && value.trim() !== '') return false
  }
  const remoteAddress = request.socket?.remoteAddress
  if (remoteAddress !== undefined && !isLoopbackIp(remoteAddress)) return false
  const host = readHeader(request.headers, 'host')
  if (host === undefined || !isLoopbackAuthority(host)) return false
  if (readHeader(request.headers, 'sec-fetch-site') === 'cross-site') return false
  const origin = readHeader(request.headers, 'origin')
  if (origin !== undefined) {
    if (origin === 'null') return false
    let originUrl: URL
    let hostUrl: URL
    try {
      originUrl = new URL(origin)
      if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false
      hostUrl = new URL(`${originUrl.protocol}//${host}`)
    } catch {
      return false
    }
    if (originUrl.host !== hostUrl.host || !isLoopbackAuthority(originUrl.host)) return false
  }
  return true
}

/**
 * Whether a Host header is one of the explicit non-loopback authorities.
 * Entries may be `host:port` or a port-less `host` matching any port.
 */
export function isTrustedAuthority(value: string, trustedHosts: readonly string[], bindHost?: string): boolean {
  const parsed = parseAuthority(value)
  if (!parsed) return false
  for (const entry of trustedHosts) {
    const trusted = parseAuthority(entry)
    if (!trusted) continue
    if (trusted.host !== parsed.host) continue
    if (trusted.port === '' || trusted.port === parsed.port) return true
  }
  if (bindHost) {
    const zoneAt = bindHost.indexOf('%')
    const address = (zoneAt === -1 ? bindHost : bindHost.slice(0, zoneAt)).toLowerCase()
    if (address === parsed.host) return true
  }
  return false
}
