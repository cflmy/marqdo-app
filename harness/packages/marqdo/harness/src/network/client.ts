/**
 * The single outbound HTTP(S) client used by MQDH.
 *
 * Callers name a purpose and a URL; this module classifies the destination,
 * pins the validated address, enforces a size/timeout budget, validates every
 * redirect hop, optionally tunnels through an HTTP CONNECT proxy, writes a
 * local audit entry and verifies an expected SHA-256 for downloads. Certificate
 * verification is always on and cannot be disabled by configuration.
 *
 * @module @marqdo/mqdh-harness/network/client
 */

import { createHash, randomBytes } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { Agent as HttpAgent, request as httpRequest } from 'node:http'
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { RequestOptions } from 'node:https'
import { connect as netConnect, isIP } from 'node:net'
import type { Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import type { TLSSocket } from 'node:tls'
import type { MdhLayout } from '../core/home.ts'
import { APP_VERSION } from '../version.ts'
import { NetworkAudit } from './audit.ts'
import type { AuditEntry } from './audit.ts'
import {
  applyMirror, authorityOf, bypassProxy, classifyUrl,
  isFakeIpTunnelAddress, isPrivateAddress, loadNetworkConfig,
} from './policy.ts'
import type { NetworkConfig, NetworkPurpose, UrlClassification } from './policy.ts'

/** Structured egress failure. */
export class NetworkError extends Error {
  override name = 'NetworkError'
  readonly code: string
  readonly status: number | null
  readonly retryable: boolean

  constructor(code: string, message: string, options: { status?: number | null; retryable?: boolean; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
    this.status = options.status ?? null
    this.retryable = options.retryable ?? false
  }
}

/** One buffered response. */
export interface EgressResponse {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer
  readonly url: string
  readonly mirror: boolean
}

/** Request options accepted by {@link EgressClient.request}. */
export interface EgressRequest {
  readonly purpose: NetworkPurpose
  readonly url: string
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string | Uint8Array
  readonly maxBytes?: number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

/** Download options accepted by {@link EgressClient.download}. */
export interface EgressDownload {
  readonly purpose: NetworkPurpose
  readonly url: string
  readonly destination: string
  readonly sha256?: string
  readonly size?: number
  readonly maxBytes?: number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: { received: number; total: number | null }) => void
}

/** Download outcome with the digest computed from received bytes. */
export interface DownloadOutcome {
  readonly path: string
  readonly size: number
  readonly sha256: string
  readonly url: string
  readonly mirror: boolean
}

/** Result of one controlled egress probe. */
export interface ProbeResult {
  readonly purpose: NetworkPurpose
  readonly configured: boolean
  readonly offline: boolean
  readonly target: string | null
  readonly allowed: boolean
  readonly code: string
  readonly reason: string
  readonly status: number | null
  readonly duration_ms: number
}

/** One opened physical exchange. */
interface StreamHandle {
  readonly response: IncomingMessage
  readonly request: ClientRequest
  readonly url: URL
  readonly mirror: boolean
  readonly durationMs: number
}

/** Addresses validated for one host. */
interface ResolvedAddress {
  readonly address: string
  readonly family: number
}

/** Whether an HTTP status is a redirect. */
function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

/** Format an IPv6 literal for a CONNECT line. */
function withBrackets(address: string): string {
  return address.includes(':') ? `[${address}]` : address
}

/** Default port of a URL. */
function finalPort(target: URL): number {
  return Number(target.port === '' ? (target.protocol === 'https:' ? 443 : 80) : target.port)
}

/** Map a thrown transport error into a stable code. */
function mapTransportError(error: unknown): NetworkError {
  if (error instanceof NetworkError) return error
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return new NetworkError('dns_failed', 'the destination host could not be resolved', { retryable: true, cause: error })
    case 'ECONNREFUSED':
      return new NetworkError('connect_refused', 'the destination refused the connection', { retryable: true, cause: error })
    case 'ECONNRESET':
      return new NetworkError('connection_reset', 'the connection was reset', { retryable: true, cause: error })
    case 'ETIMEDOUT':
    case 'ESOCKETTIMEDOUT':
      return new NetworkError('timeout', 'the request timed out', { retryable: true, cause: error })
    case 'CERT_HAS_EXPIRED':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return new NetworkError('tls_error', `certificate verification failed: ${code}`, { cause: error })
    default:
      return new NetworkError('transport_failed', error instanceof Error ? error.message : String(error), { cause: error })
  }
}

/** The shared egress client. */
export class EgressClient {
  readonly config: NetworkConfig
  readonly #audit: NetworkAudit | null
  #ca: Promise<Buffer[] | undefined> | null = null

  constructor(config: NetworkConfig, options: { audit?: NetworkAudit | null } = {}) {
    this.config = config
    this.#audit = options.audit ?? null
  }

  /**
   * Build the client for one application home.
   * @param layout - application layout (config and evidence paths).
   * @param overrides - explicit overrides used by tests and enterprise setups.
   */
  static async open(layout: MdhLayout, overrides: Partial<NetworkConfig> = {}): Promise<EgressClient> {
    const base = await loadNetworkConfig(layout)
    const config: NetworkConfig = {
      ...base,
      ...overrides,
      proxy: overrides.proxy ?? base.proxy,
      mirrors: overrides.mirrors ?? base.mirrors,
      allowedHosts: overrides.allowedHosts ?? base.allowedHosts,
      allowLoopback: overrides.allowLoopback ?? base.allowLoopback,
      allowPrivate: overrides.allowPrivate ?? base.allowPrivate,
    }
    const audit = config.audit ? new NetworkAudit(join(layout.evidence, 'network', 'audit.jsonl')) : null
    return new EgressClient(config, { audit })
  }

  /** Classify one URL; throws a coded error when it is not admissible. */
  classify(url: string, purpose: NetworkPurpose): UrlClassification {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new NetworkError('invalid_url', `invalid URL: ${url}`)
    }
    const mirrored = applyMirror(parsed, purpose, this.config)
    const result = classifyUrl(mirrored.url, purpose, this.config)
    if (!result.allowed) throw new NetworkError(result.code, result.reason)
    return result
  }

  /** Buffered request with redirect and size enforcement. */
  async request(options: EgressRequest): Promise<EgressResponse> {
    const maxBytes = options.maxBytes ?? 8 * 1024 * 1024
    const method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
    let current = this.#prepare(options.url, options.purpose)
    let body = options.body
    for (let hop = 0; ; hop++) {
      const handle = await this.#send(current.url, {
        method,
        headers: { ...options.headers },
        body,
        timeoutMs: options.timeoutMs ?? this.config.timeoutMs,
        signal: options.signal,
        purpose: options.purpose,
        mirror: current.mirror,
      })
      const status = handle.response.statusCode ?? 0
      if (isRedirect(status)) {
        const location = handle.response.headers.location
        handle.response.resume()
        handle.request.destroy()
        if (typeof location !== 'string') {
          throw new NetworkError('redirect_invalid', 'redirect response has no Location', { status })
        }
        if (method !== 'GET' && method !== 'HEAD') {
          throw new NetworkError('redirect_denied', 'refusing to replay a non-GET request on redirect', { status })
        }
        if (hop >= this.config.maxRedirects) {
          throw new NetworkError('redirect_limit', `more than ${this.config.maxRedirects} redirects`, { status })
        }
        const next = new URL(location, current.url)
        const classified = classifyUrl(next, options.purpose, this.config)
        if (!classified.allowed) {
          throw new NetworkError(classified.code, `redirect target refused: ${classified.reason}`)
        }
        current = { url: next, mirror: classified.mirror }
        body = undefined
        continue
      }
      const declared = Number(handle.response.headers['content-length'] ?? '0')
      if (Number.isFinite(declared) && declared > maxBytes) {
        handle.request.destroy()
        throw new NetworkError('too_large', `response declares ${declared} bytes, limit is ${maxBytes}`, { status })
      }
      const chunks: Buffer[] = []
      let total = 0
      try {
        for await (const chunk of handle.response) {
          const bytes = Buffer.from(chunk)
          total += bytes.byteLength
          if (total > maxBytes) {
            handle.request.destroy()
            throw new NetworkError('too_large', `response exceeds ${maxBytes} bytes`, { status })
          }
          chunks.push(bytes)
        }
      } catch (error) {
        throw mapTransportError(error)
      }
      await this.#record({
        at: new Date().toISOString(),
        purpose: options.purpose,
        method,
        authority: authorityOf(current.url),
        status,
        bytes: total,
        duration_ms: handle.durationMs,
        mirror: current.mirror,
        outcome: status >= 400 ? 'error' : 'ok',
        code: status >= 400 ? `http_${status}` : null,
      })
      return {
        status, headers: handle.response.headers, body: Buffer.concat(chunks),
        url: current.url.toString(), mirror: current.mirror,
      }
    }
  }

  /**
   * Download with digest verification and atomic rename.
   *
   * A configured mirror is tried first and falls back to the primary authority
   * only on unavailability. A digest mismatch never falls back.
   */
  async download(options: EgressDownload): Promise<DownloadOutcome> {
    const prepared = this.#prepare(options.url, options.purpose)
    try {
      return await this.#downloadOnce(options, prepared.url, prepared.mirror)
    } catch (error) {
      const fallbackable = error instanceof NetworkError
        && prepared.mirror
        && !this.config.offline
        && (error.retryable || error.code.startsWith('http_5') || error.code === 'proxy_tunnel_rejected')
      if (!fallbackable) throw error
      return await this.#downloadOnce(options, new URL(options.url), false)
    }
  }

  /** One download attempt, following policy-validated redirects. */
  async #downloadOnce(options: EgressDownload, url: URL, mirror: boolean): Promise<DownloadOutcome> {
    const maxBytes = options.maxBytes ?? this.config.maxBytes
    let currentUrl = url
    let currentMirror = mirror
    let handle!: StreamHandle
    let status = 0
    for (let hop = 0; ; hop++) {
      handle = await this.#send(currentUrl, {
        method: 'GET',
        headers: {},
        timeoutMs: options.timeoutMs ?? this.config.timeoutMs,
        signal: options.signal,
        purpose: options.purpose,
        mirror: currentMirror,
      })
      status = handle.response.statusCode ?? 0
      if (!isRedirect(status)) break
      const location = handle.response.headers.location
      handle.response.resume()
      handle.request.destroy()
      if (typeof location !== 'string') {
        throw new NetworkError('redirect_invalid', 'redirect response has no Location', { status })
      }
      if (hop >= this.config.maxRedirects) {
        throw new NetworkError('redirect_limit', `more than ${this.config.maxRedirects} redirects`, { status })
      }
      const next = new URL(location, currentUrl)
      const classified = classifyUrl(next, options.purpose, this.config)
      if (!classified.allowed) {
        throw new NetworkError(classified.code, `redirect target refused: ${classified.reason}`)
      }
      currentUrl = next
      currentMirror = classified.mirror
    }
    if (status !== 200) {
      handle.request.destroy()
      throw new NetworkError(`http_${status}`, `download failed with HTTP ${status}`, { status, retryable: status >= 500 })
    }
    const declared = Number(handle.response.headers['content-length'] ?? '0')
    if (Number.isFinite(declared) && declared > 0) {
      if (declared > maxBytes) {
        handle.request.destroy()
        throw new NetworkError('too_large', `download declares ${declared} bytes, limit is ${maxBytes}`, { status })
      }
      if (options.size !== undefined && declared > options.size) {
        handle.request.destroy()
        throw new NetworkError('too_large', `download declares ${declared} bytes, expected ${options.size}`, { status })
      }
    }
    await mkdir(dirname(options.destination), { recursive: true, mode: 0o700 })
    const temporary = join(dirname(options.destination), `.${randomBytes(8).toString('hex')}.part`)
    const file = await open(temporary, 'wx', 0o600)
    const hash = createHash('sha256')
    let received = 0
    let lastReport = 0
    let complete = false
    try {
      try {
        for await (const chunk of handle.response) {
          const bytes = Buffer.from(chunk)
          received += bytes.byteLength
          if (received > maxBytes || (options.size !== undefined && received > options.size)) {
            throw new NetworkError('too_large', `download exceeds its ${options.size ?? maxBytes} byte budget`, { status })
          }
          hash.update(bytes)
          await file.write(bytes)
          const now = Date.now()
          if (options.onProgress !== undefined && now - lastReport >= 100) {
            lastReport = now
            options.onProgress({
              received,
              total: Number.isFinite(declared) && declared > 0 ? declared : options.size ?? null,
            })
          }
        }
        await file.sync()
        complete = true
      } catch (error) {
        throw mapTransportError(error)
      }
    } finally {
      await file.close()
      if (!complete) await rm(temporary, { force: true })
    }
    const sha256 = hash.digest('hex')
    if (options.sha256 !== undefined && sha256 !== options.sha256.toLowerCase()) {
      await rm(temporary, { force: true })
      throw new NetworkError('digest_mismatch', `SHA-256 mismatch: got ${sha256}, expected ${options.sha256}`)
    }
    if (options.size !== undefined && received !== options.size) {
      await rm(temporary, { force: true })
      throw new NetworkError('size_mismatch', `size mismatch: got ${received}, expected ${options.size}`)
    }
    await rename(temporary, options.destination)
    options.onProgress?.({ received, total: received })
    await this.#record({
      at: new Date().toISOString(),
      purpose: options.purpose,
      method: 'GET',
      authority: authorityOf(currentUrl),
      status,
      bytes: received,
      duration_ms: handle.durationMs,
      mirror: currentMirror,
      outcome: 'ok',
      code: null,
    })
    return { path: options.destination, size: received, sha256, url: currentUrl.toString(), mirror: currentMirror }
  }

  /** Controlled probe for `mqdh network check`; never sends credentials or bodies. */
  async probe(purpose: NetworkPurpose): Promise<ProbeResult> {
    if (purpose === 'model' || purpose === 'knowledge-embedding') {
      const authority = this.config.allowedHosts[0]
      if (authority === undefined) return this.#unconfigured(purpose)
      const scheme = this.config.allowLoopback.includes(authority) || this.config.allowPrivate.includes(authority)
        ? 'http'
        : 'https'
      return await this.#probeUrl(`${scheme}://${authority}/`, purpose)
    }
    const target = purpose === 'issue'
      ? `${this.config.issueEndpoint}/version`
      : `${this.config.releaseAuthority}/api/v1/version`
    return await this.#probeUrl(target, purpose)
  }

  /** Probe one URL and report deny/status without response content. */
  async #probeUrl(target: string, purpose: NetworkPurpose): Promise<ProbeResult> {
    const started = performance.now()
    let classification: UrlClassification
    try {
      classification = this.classify(target, purpose)
    } catch (error) {
      return {
        purpose, configured: true, offline: this.config.offline, target,
        allowed: false, code: error instanceof NetworkError ? error.code : 'probe_failed',
        reason: error instanceof Error ? error.message : String(error), status: null,
        duration_ms: Math.round(performance.now() - started),
      }
    }
    if (this.config.offline) {
      return {
        purpose, configured: true, offline: true, target,
        allowed: classification.allowed, code: 'offline_denied',
        reason: 'offline mode skips network probes', status: null,
        duration_ms: Math.round(performance.now() - started),
      }
    }
    try {
      const response = await this.request({ purpose, url: target, method: 'GET', maxBytes: 256 * 1024, timeoutMs: 10_000 })
      return {
        purpose, configured: true, offline: false, target,
        allowed: true, code: response.status < 400 ? 'allowed' : `http_${response.status}`,
        reason: `probe completed with HTTP ${response.status}`,
        status: response.status, duration_ms: Math.round(performance.now() - started),
      }
    } catch (error) {
      return {
        purpose, configured: true, offline: this.config.offline, target,
        allowed: true, code: error instanceof NetworkError ? error.code : 'probe_failed',
        reason: error instanceof Error ? error.message : String(error),
        status: error instanceof NetworkError ? error.status : null,
        duration_ms: Math.round(performance.now() - started),
      }
    }
  }

  /** Default probe result for a purpose with no configured destination. */
  #unconfigured(purpose: NetworkPurpose): ProbeResult {
    return {
      purpose, configured: false, offline: this.config.offline, target: null,
      allowed: false, code: 'not_configured',
      reason: 'no destination is configured for this purpose', status: null, duration_ms: 0,
    }
  }

  /** Recent audit entries (bounded). */
  async recentAudit(limit = 20): Promise<AuditEntry[]> {
    return this.#audit === null ? [] : await this.#audit.recent(limit)
  }

  /** Resolve, classify and mirror-rewrite a URL without sending anything. */
  #prepare(raw: string, purpose: NetworkPurpose): { url: URL; mirror: boolean } {
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      throw new NetworkError('invalid_url', `invalid URL: ${raw}`)
    }
    const mirrored = applyMirror(parsed, purpose, this.config)
    const classification = classifyUrl(mirrored.url, purpose, this.config)
    if (!classification.allowed) {
      void this.#record({
        at: new Date().toISOString(),
        purpose,
        method: 'GET',
        authority: classification.authority,
        status: null,
        bytes: 0,
        duration_ms: 0,
        mirror: mirrored.mirror,
        outcome: 'denied',
        code: classification.code,
      })
      throw new NetworkError(classification.code, classification.reason)
    }
    return { url: mirrored.url, mirror: mirrored.mirror }
  }

  /** Resolve a host and reject private answers unless explicitly allowed. */
  async #resolve(target: URL): Promise<ResolvedAddress[]> {
    const host = target.hostname.replace(/^\[|\]$/g, '')
    const authority = authorityOf(target)
    const privateAllowed = this.config.allowPrivate.includes(authority)
      || this.config.allowLoopback.includes(authority)
    const addresses = await dnsLookup(host, { all: true, verbatim: true }).then(
      list => list,
      (error: unknown) => { throw mapTransportError(error) },
    )
    if (addresses.length === 0) throw new NetworkError('dns_failed', `no address for ${host}`, { retryable: true })
    const fakeIpAllowed = target.protocol === 'https:' && isIP(host) === 0
    for (const entry of addresses) {
      if (isPrivateAddress(entry.address) && !privateAllowed && !(fakeIpAllowed && isFakeIpTunnelAddress(entry.address))) {
        throw new NetworkError('private_address_denied', `${host} resolves to private address ${entry.address}`)
      }
    }
    return addresses.map(entry => ({ address: entry.address, family: entry.family }))
  }

  /** Read the configured CA bundle once. */
  async #caBundle(): Promise<Buffer[] | undefined> {
    if (this.config.caFile === null) return undefined
    this.#ca ??= readFile(this.config.caFile).then(
      (bytes): Buffer[] => [bytes],
      (error: unknown) => {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        throw new NetworkError('ca_unreadable', `cannot read CA bundle ${this.config.caFile}: ${code ?? 'error'}`, { cause: error })
      },
    )
    return await this.#ca
  }

  /** Open one physical request, bypassing redirect handling. */
  async #send(target: URL, options: {
    method: string
    headers: Record<string, string>
    body?: string | Uint8Array | undefined
    timeoutMs: number
    signal?: AbortSignal | undefined
    purpose: NetworkPurpose
    mirror: boolean
  }): Promise<StreamHandle> {
    if (options.signal?.aborted) throw new NetworkError('aborted', 'request was cancelled')
    const started = performance.now()
    const classification = classifyUrl(target, options.purpose, this.config)
    if (!classification.allowed) throw new NetworkError(classification.code, classification.reason)
    const addresses = await this.#resolve(target)
    const chosen = addresses[0]
    if (chosen === undefined) throw new NetworkError('dns_failed', 'no usable address')
    const ca = await this.#caBundle()
    const proxyUrl = this.#proxyFor(target)
    const headers: Record<string, string> = {
      'user-agent': `marqdo-harness/${APP_VERSION}`,
      accept: '*/*',
      connection: 'close',
      host: target.host,
      ...options.headers,
    }
    if (options.body !== undefined) headers['content-length'] = String(Buffer.byteLength(options.body))
    let socket: Socket | TLSSocket | undefined
    try {
      if (proxyUrl !== null) {
        socket = await this.#openProxyTunnel(proxyUrl, target, chosen, options.timeoutMs, options.signal)
      }
      const request = this.#createRequest(target, chosen, ca, socket, {
        method: options.method,
        headers,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      })
      const connectTimer = setTimeout(() => {
        request.destroy(new NetworkError('timeout', `request exceeded ${options.timeoutMs} ms`))
      }, options.timeoutMs)
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        let settled = false
        const fail = (error: unknown): void => {
          if (settled) return
          settled = true
          clearTimeout(connectTimer)
          reject(mapTransportError(error))
        }
        request.once('response', (incoming) => {
          clearTimeout(connectTimer)
          if (settled) { incoming.resume(); return }
          settled = true
          resolve(incoming)
        })
        request.once('error', fail)
        if (options.body !== undefined) request.end(options.body)
        else request.end()
      })
      return { response, request, url: target, mirror: options.mirror, durationMs: Math.round(performance.now() - started) }
    } catch (error) {
      socket?.destroy()
      throw mapTransportError(error)
    }
  }

  /** Choose the proxy for a target, honoring NO_PROXY. */
  #proxyFor(target: URL): URL | null {
    if (bypassProxy(target, this.config.proxy.noProxy)) return null
    const configured = target.protocol === 'https:' ? this.config.proxy.https : this.config.proxy.http
    if (configured === null || configured.trim() === '') return null
    let proxy: URL
    try {
      proxy = new URL(configured)
    } catch {
      throw new NetworkError('proxy_invalid', 'the configured proxy is not a valid URL')
    }
    if (proxy.protocol !== 'http:') {
      throw new NetworkError('proxy_unsupported_scheme', `proxy scheme ${proxy.protocol} is not supported; use an HTTP CONNECT proxy`)
    }
    return proxy
  }

  /** Create the request object, direct or over an established socket. */
  #createRequest(
    target: URL,
    chosen: ResolvedAddress,
    ca: Buffer[] | undefined,
    socket: Socket | TLSSocket | undefined,
    options: {
      method: string
      headers: Record<string, string>
      timeoutMs: number
      signal?: AbortSignal | undefined
    },
  ): ClientRequest {
    const secure = target.protocol === 'https:'
    const servername = target.hostname.replace(/^\[|\]$/g, '')
    const common: RequestOptions = {
      method: options.method,
      headers: options.headers,
      path: `${target.pathname}${target.search}`,
      port: finalPort(target),
      agent: false,
    }
    if (ca !== undefined) common.ca = ca
    if (secure) common.servername = servername
    if (socket !== undefined) {
      const established = socket
      const tunnelAgent = new HttpAgent({ keepAlive: false })
      tunnelAgent.createConnection = (): Socket => established
      common.agent = tunnelAgent
    } else {
      common.hostname = chosen.address
      common.family = chosen.family
    }
    // When a proxy tunnel socket is supplied, `#openProxyTunnel` has already
    // wrapped HTTPS targets in TLS, so HTTP/1.1 framing rides directly on that
    // socket via `httpRequest` and a single-use Agent instead of opening a
    // second connection in `https`.
    const request = secure && socket === undefined ? httpsRequest(common) : httpRequest(common)
    request.setTimeout(options.timeoutMs, () => {
      request.destroy(new NetworkError('timeout', `request exceeded ${options.timeoutMs} ms`))
    })
    if (options.signal !== undefined) {
      if (options.signal.aborted) request.destroy(new NetworkError('aborted', 'request was cancelled'))
      else options.signal.addEventListener('abort', () => request.destroy(new NetworkError('aborted', 'request was cancelled')), { once: true })
    }
    return request
  }

  /** Open a CONNECT tunnel to the validated address and wrap it in TLS. */
  async #openProxyTunnel(
    proxy: URL,
    target: URL,
    _address: ResolvedAddress,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<TLSSocket | Socket> {
    const proxyPort = Number(proxy.port === '' ? 80 : proxy.port)
    const raw = await new Promise<Socket>((resolve, reject) => {
      const socket = netConnect({ host: proxy.hostname, port: proxyPort })
      const timer = setTimeout(() => {
        socket.destroy()
        reject(new NetworkError('proxy_timeout', 'connecting to the proxy timed out', { retryable: true }))
      }, timeoutMs)
      socket.once('connect', () => { clearTimeout(timer); resolve(socket) })
      socket.once('error', (error) => {
        clearTimeout(timer)
        socket.destroy()
        reject(new NetworkError('proxy_failed', `proxy connection failed: ${error.message}`, { retryable: true, cause: error }))
      })
      if (signal !== undefined) {
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          socket.destroy()
          reject(new NetworkError('aborted', 'request was cancelled'))
        }, { once: true })
      }
    })
    const connectHost = target.hostname.replace(/^\[|\]$/g, '')
    const connectAuthority = `${withBrackets(connectHost)}:${finalPort(target)}`
    const credentials = proxy.username === ''
      ? ''
      : `proxy-authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}\r\n`
    raw.write(`CONNECT ${connectAuthority} HTTP/1.1\r\nhost: ${connectAuthority}\r\n${credentials}\r\n`)
    const head = await new Promise<string>((resolve, reject) => {
      let buffer = ''
      const finish = (error: NetworkError | null): void => {
        clearTimeout(timer)
        raw.removeListener('data', onData)
        if (error === null) resolve(buffer)
        else { raw.destroy(); reject(error) }
      }
      const timer = setTimeout(() => finish(new NetworkError('proxy_timeout', 'proxy CONNECT timed out', { retryable: true })), timeoutMs)
      const onData = (chunk: Buffer): void => {
        buffer += chunk.toString('latin1')
        if (buffer.length > 16 * 1024) { finish(new NetworkError('proxy_failed', 'proxy CONNECT response is too large')); return }
        if (buffer.includes('\r\n\r\n')) finish(null)
      }
      raw.on('data', onData)
      raw.once('error', error => finish(new NetworkError('proxy_failed', `proxy CONNECT failed: ${error.message}`, { retryable: true, cause: error })))
    })
    const status = /^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1]
    if (status !== '200') {
      raw.destroy()
      throw new NetworkError('proxy_tunnel_rejected', `proxy CONNECT returned ${status ?? 'no status'}`, { retryable: true })
    }
    if (target.protocol !== 'https:') return raw
    const ca = await this.#caBundle()
    return await new Promise<TLSSocket>((resolve, reject) => {
      const secure = tlsConnect({
        socket: raw,
        servername: target.hostname.replace(/^\[|\]$/g, ''),
        ...(ca === undefined ? {} : { ca }),
        rejectUnauthorized: true,
      })
      secure.once('secureConnect', () => resolve(secure))
      secure.once('error', error => reject(mapTransportError(error)))
      if (signal !== undefined) signal.addEventListener('abort', () => secure.destroy(new NetworkError('aborted', 'request was cancelled')), { once: true })
    })
  }

  /** Append one audit entry when auditing is enabled. */
  async #record(entry: AuditEntry): Promise<void> {
    if (this.#audit !== null) await this.#audit.record(entry)
  }
}
