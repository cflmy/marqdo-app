/**
 * The `/mqdh` workbench over the existing DSH web server.
 *
 * The page is served by the same listener that serves the DSH client, binds to
 * the same loopback address by default, and calls a same-origin JSON API.
 * Mutating requests pass the Host/Origin/Sec-Fetch-Site fence before the body
 * is read; the page itself is static, has no external assets and escapes every
 * dynamic value as text.
 *
 * @module @marqdo/mqdh-harness/web
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute, join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { MdhRuntime } from '../runtime.ts'
import { defaultBootstrapChannel } from '../bootstrap/manager.ts'
import { NETWORK_PURPOSES } from '../network/policy.ts'
import type { DiagnosticArea } from '../diagnostics/contract.ts'
import { discoverRelease } from '../ecosystem/sources.ts'
import { parseSourceConfig } from '../market/config.ts'
import { MarketError } from '../market/errors.ts'
import { ReaderError } from '../reader/errors.ts'
import { ScopeError } from '../execution/scope.ts'
import { ProjectKnowledgeError } from '../knowledge/project.ts'
import type { ComponentKind } from '../dev/types.ts'
import { runProcess } from '../core/process.ts'
import { APP_CSS, APP_HTML, BRAND_IMAGES, APP_JS } from './assets.ts'
import { isDirectLoopbackRequest, isLoopbackAuthority, isTrustedAuthority } from './trust.ts'
import type { LoopbackAuthRequest } from './trust.ts'

/** Stable Cordis plugin name. */
export const name = 'mqdh-web'

/** Services required by the workbench. */
export const inject = ['webServer', 'mqdhRuntime']

/** JSON response helper. */
function json(res: ServerResponse, status: number, body: unknown): void {
  const text = `${JSON.stringify(body)}\n`
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  })
  res.end(text)
}

/** Error with an explicit HTTP status. */
class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Read a bounded request body. */
async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk)
    total += bytes.byteLength
    if (total > maxBytes) throw new HttpError(413, 'request body exceeds its limit')
    chunks.push(bytes)
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk)))
}

/** Parse a JSON body. */
async function readJson(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<Record<string, unknown>> {
  const body = await readBody(req, maxBytes)
  if (body.byteLength === 0) return {}
  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object')
    return parsed as Record<string, unknown>
  } catch {
    throw new HttpError(400, 'invalid JSON body')
  }
}

/** Require a non-empty string field. */
function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  if (typeof value !== 'string' || value.trim() === '') throw new HttpError(400, `missing ${key}`)
  return value
}

/** Register the routes for one runtime. */
function registerRoutes(
  ctx: Context,
  runtime: MdhRuntime,
  config: { trustedHosts: readonly string[]; bindHost?: string | undefined },
): void {
  const webServer = ctx.get('webServer') as {
    register(route: {
      kind: 'prefix'
      path: string
      auth?: string
      handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
    }): () => void
  } | undefined
  if (!webServer) throw new Error('mqdh-web requires the webServer service')
  const fence = (req: IncomingMessage): void => {
    const host = req.headers.host
    if (typeof host !== 'string' || host === '') throw new HttpError(403, 'missing Host header')
    if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'cross-site request refused')
    const origin = req.headers.origin
    if (typeof origin === 'string' && origin !== 'null') {
      let originHost: string | undefined
      try {
        const url = new URL(origin)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('scheme')
        originHost = url.host
      } catch {
        throw new HttpError(403, 'opaque Origin refused')
      }
      if (originHost !== host) throw new HttpError(403, 'Origin does not match Host')
    }
    if (!isLoopbackAuthority(host) && !isTrustedAuthority(host, config.trustedHosts, config.bindHost)) {
      throw new HttpError(403, 'Host is not a loopback, bind or trusted authority')
    }
  }
  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
      const pathname = url.pathname.replace(/\/+$/, '') || '/'
      if (pathname === '/mqdh' && (req.method === 'GET' || req.method === 'HEAD')) {
        const embedded = url.searchParams.get('embedded') === '1'
        if (embedded) fence(req)
        const html = APP_HTML.replace('__MQDH_ORIGIN__', JSON.stringify(url.origin))
          .replace('__MQDH_EMBEDDED__', embedded ? ' data-embedded' : '')
        const ancestors = embedded ? "'self'" : "'none'"
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': Buffer.byteLength(html),
          'content-security-policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors ${ancestors}`,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'cache-control': 'no-store',
        })
        res.end(req.method === 'HEAD' ? undefined : html)
        return
      }
      const brand = BRAND_IMAGES.get(pathname)
      if (brand !== undefined && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': brand.length,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-cache',
        })
        res.end(req.method === 'HEAD' ? undefined : brand)
        return
      }
      if (pathname === '/mqdh/app.css' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' })
        res.end(APP_CSS)
        return
      }
      if (pathname === '/mqdh/app.js' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
        res.end(APP_JS)
        return
      }
      if (!pathname.startsWith('/mqdh/api/')) throw new HttpError(404, 'not found')
      // Every API read and write is same-origin only; the fence also rejects DNS rebinding.
      fence(req)
      await handleApi(req, res, pathname.slice('/mqdh/api'.length), url, runtime)
    } catch (error) {
      if (error instanceof HttpError) { json(res, error.status, { error: error.message }); return }
      if (error instanceof MarketError) { json(res, 409, { error: error.message, code: error.code }); return }
      if (error instanceof ReaderError) { json(res, 409, { error: error.message, code: error.code }); return }
      if (error instanceof ScopeError) { json(res, 409, { error: error.message, code: error.code }); return }
      if (error instanceof ProjectKnowledgeError) {
        const status = error.code === 'knowledge.out_of_scope' || error.code === 'knowledge.invalid_query' ? 400
          : error.code === 'knowledge.source_missing' || error.code === 'knowledge.scope_missing' ? 404
            : 409
        json(res, status, { error: error.message, code: error.code })
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      const path = req.url ?? ''
      const area: DiagnosticArea = path.startsWith('/mqdh/api/knowledge') ? 'knowledge'
        : path.startsWith('/mqdh/api/ecosystem') ? 'ecosystem'
          : path.startsWith('/mqdh/api/document') ? 'cli'
            : path.startsWith('/mqdh/api/bootstrap') ? 'bootstrap'
              : path.startsWith('/mqdh/api/update') ? 'update'
                : 'web'
      void runtime.diagnostics.capture({
        code: area === 'web' ? 'web.request_failed' : `${area}.operation_failed`,
        area,
        phase: 'http',
        message: message.slice(0, 300),
        detail: { route: path, method: req.method ?? null },
        cause: error,
      }).catch(() => undefined)
      json(res, 500, { error: message })
    }
  }
  // The workbench is a same-origin, loopback-first page with its own Host and
  // Origin fence. It does not read or mutate DSH session state, so it registers
  // as the documented anonymous route; DSH's own UI and /api keep browser auth.
  ctx.effect(() => webServer.register({ kind: 'prefix', path: '/mqdh', auth: 'anonymous', handler }))
}

/** Route one API request. */
async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  url: URL,
  runtime: MdhRuntime,
): Promise<void> {
  const method = req.method ?? 'GET'
  if (path === '/status' && method === 'GET') {
    json(res, 200, await runtime.status())
    return
  }
  if (path === '/diagnostics' && method === 'GET') {
    const status = await runtime.status()
    json(res, 200, {
      schema: 'marqdo.mqdh.diagnostics',
      schema_version: 1,
      generated_at: new Date().toISOString(),
      redacted: true,
      app: { name: 'marqdo-harness', command: 'mqdh' },
      environment: {
        platform: status.platform, node: status.node,
        home: '$MQDH_HOME', workspace: '$WORKSPACE',
        runtime: status.ecosystem.runtime, std: status.ecosystem.std,
      },
      responsibility: [
        { area: 'CLI/runtime/protocol', repository: 'cflmy/marqdo-cli' },
        { area: 'stdlib', repository: 'cflmy/marqdo-std-*' },
        { area: 'extension', repository: 'cflmy/marqdo-ext-*' },
        { area: 'knowledge index', repository: 'cflmy/marqdo-knowledge' },
        { area: 'view/export', repository: 'cflmy/marqdo-view' },
        { area: 'application', repository: 'cflmy/marqdo-app-harness' },
      ],
      bootstrap: {
        status: (await runtime.bootstrap.state()).status,
        phase: (await runtime.bootstrap.state()).phase,
      },
      reports: {
        local: (await runtime.diagnostics.list(200)).length,
      },
      note: 'No private knowledge, session text, credentials or absolute user paths are included.',
    })
    return
  }
  if (path === '/knowledge/collections' && method === 'GET') {
    const collections = await runtime.knowledge.collections()
    const states = await Promise.all(collections.map(async collection => ({
      ...collection,
      index: await runtime.knowledge.indexState(collection.id).catch(() => undefined),
    })))
    json(res, 200, { collections: states })
    return
  }
  if (path === '/knowledge/collections' && method === 'POST') {
    const body = await readJson(req)
    const collection = await runtime.knowledge.create({
      name: stringField(body, 'name'),
      description: typeof body.description === 'string' ? body.description : '',
    })
    json(res, 201, { collection })
    return
  }
  const collectionMatch = /^\/knowledge\/collections\/([a-z0-9-]+)(\/[a-z]+)?$/.exec(path)
  if (collectionMatch) {
    const id = collectionMatch[1]
    if (id === undefined) throw new HttpError(400, 'missing collection id')
    const sub = collectionMatch[2] ?? ''
    if (sub === '' && method === 'DELETE') {
      await runtime.knowledge.delete(id)
      json(res, 200, { deleted: id })
      return
    }
    if (sub === '/enabled' && method === 'PUT') {
      const body = await readJson(req)
      if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled must be a boolean')
      json(res, 200, { collection: await runtime.knowledge.setEnabled(id, body.enabled) })
      return
    }
    if (sub === '/import' && method === 'POST') {
      const body = await readJson(req, 16 * 1024 * 1024)
      const result = await runtime.knowledge.import({
        collection: id,
        paths: Array.isArray(body.paths) ? body.paths.filter((value): value is string => typeof value === 'string') : [],
        contents: typeof body.filename === 'string' && typeof body.content === 'string'
          ? [{ filename: body.filename, content: body.content }]
          : undefined,
      })
      json(res, 200, result)
      return
    }
    if (sub === '/compile' && method === 'POST') {
      json(res, 200, { index: await runtime.knowledge.compile(id) })
      return
    }
    if (sub === '/export' && method === 'POST') {
      const body = await readJson(req)
      const destination = stringField(body, 'destination')
      if (isAbsolute(destination)) throw new HttpError(400, 'export destination must be workspace-relative')
      const target = join(runtime.workspace, destination)
      const rel = relative(runtime.workspace, target)
      if (rel.startsWith('..') || isAbsolute(rel)) throw new HttpError(400, 'export destination escapes the workspace')
      json(res, 200, await runtime.knowledge.export(id, target))
      return
    }
  }
  if (path === '/knowledge/search' && method === 'GET') {
    const query = url.searchParams.get('q') ?? ''
    const collection = url.searchParams.get('collection')
    const limit = Number.parseInt(url.searchParams.get('limit') ?? '8', 10)
    if (query.trim() === '') throw new HttpError(400, 'missing q')
    json(res, 200, await runtime.searchKnowledge(query, {
      collections: collection ? [collection] : undefined,
      limit: Number.isFinite(limit) ? limit : 8,
    }))
    return
  }
  if (path === '/ecosystem' && method === 'GET') {
    json(res, 200, {
      ecosystem: await runtime.ecosystem.status(),
      project: await runtime.projectDependencies(),
    })
    return
  }
  if (path === '/reader/status' && method === 'GET') {
    json(res, 200, await runtime.readerStatus())
    return
  }
  if (path === '/reader/open' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'opening the reader requires explicit confirmation')
    const kind = body.kind
    if (kind !== 'workspace' && kind !== 'knowledge') throw new HttpError(400, 'kind must be workspace or knowledge')
    const sourcePath = stringField(body, 'path')
    let theme: 'light' | 'dark' | undefined
    if (body.theme !== undefined) {
      if (body.theme !== 'light' && body.theme !== 'dark') throw new HttpError(400, 'theme must be light or dark')
      theme = body.theme
    }
    const collection = typeof body.collection === 'string' && body.collection.trim() !== '' ? body.collection.trim() : undefined
    const anchor = typeof body.anchor === 'string' && body.anchor.trim() !== '' ? body.anchor.trim() : undefined
    json(res, 200, await runtime.openReader({
      kind,
      path: sourcePath,
      ...(collection === undefined ? {} : { collection }),
      ...(theme === undefined ? {} : { theme }),
      ...(anchor === undefined ? {} : { anchor }),
      ...(body.force === true ? { force: true } : {}),
    }))
    return
  }
  if (path === '/reader/source' && method === 'GET') {
    const kind = url.searchParams.get('kind') ?? 'workspace'
    if (kind !== 'workspace' && kind !== 'knowledge') throw new HttpError(400, 'kind must be workspace or knowledge')
    const sourcePath = url.searchParams.get('path') ?? ''
    if (sourcePath === '') throw new HttpError(400, 'missing path')
    const collection = url.searchParams.get('collection') ?? undefined
    json(res, 200, await runtime.readerSource({
      kind,
      path: sourcePath,
      ...(collection === undefined || collection === '' ? {} : { collection }),
    }))
    return
  }
  const readerPackageMatch = /^\/reader\/package\/([a-f0-9]{64})\/(.+)$/.exec(path)
  if (readerPackageMatch && method === 'GET') {
    const id = readerPackageMatch[1]
    const encodedPath = readerPackageMatch[2]
    if (id === undefined || encodedPath === undefined) throw new HttpError(400, 'invalid reader package path')
    let filePath: string
    try {
      filePath = decodeURIComponent(encodedPath)
    } catch {
      throw new HttpError(400, 'invalid reader package path')
    }
    const file = await runtime.reader.packageFile(id, filePath)
    res.writeHead(200, {
      'content-type': file.contentType,
      'content-length': file.body.byteLength,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      ...(file.contentType.startsWith('text/html')
        ? { 'content-security-policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'" }
        : {}),
    })
    res.end(file.body)
    return
  }
  if (path === '/market' && method === 'GET') {
    const config = await runtime.market.config()
    json(res, 200, {
      config: {
        sources: config.sources.map(source => ({
          id: source.id,
          kind: source.kind,
          label: source.label,
          base: source.base,
          path: source.path,
          owners: source.owners,
          topics: source.topics,
          repositories: source.repositories,
          default_kind: source.default_kind,
        })),
        cache_ttl_ms: config.cache_ttl_ms,
        offline: config.offline,
      },
      index: await runtime.market.current(),
      capabilities: await runtime.capabilities.capabilities(),
      events: await runtime.market.events(20),
      project: await runtime.projectDependencies(),
      project_digest: runtime.capabilities.projectDigest(),
    })
    return
  }
  if (path === '/market/refresh' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'market refresh requires explicit confirmation')
    json(res, 200, { index: await runtime.market.refresh({ force: true }) })
    return
  }
  if (path === '/market/install' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'market install requires explicit confirmation')
    const key = stringField(body, 'key')
    json(res, 200, await runtime.capabilities.install(key, { allowBuild: body.allow_build === true }))
    return
  }
  if (path === '/market/activate' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'activation requires explicit confirmation')
    const key = stringField(body, 'key')
    const sha256 = typeof body.sha256 === 'string' && body.sha256.trim() !== '' ? body.sha256.trim() : undefined
    json(res, 200, { capability: await runtime.capabilities.activate(key, sha256) })
    return
  }
  if (path === '/market/uninstall' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'uninstall requires explicit confirmation')
    const key = stringField(body, 'key')
    json(res, 200, await runtime.capabilities.uninstall(key, { force: body.force === true }))
    return
  }
  if (path === '/market/enable' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'enabling a capability requires explicit confirmation')
    const key = stringField(body, 'key')
    const scope = body.scope
    if (scope !== 'global' && scope !== 'session' && scope !== 'project') {
      throw new HttpError(400, 'scope must be global, session or project')
    }
    const id = typeof body.id === 'string' && body.id.trim() !== '' ? body.id.trim() : undefined
    json(res, 200, { capability: await runtime.capabilities.enable(key, { kind: scope, id }) })
    return
  }
  if (path === '/market/disable' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'disabling a capability requires explicit confirmation')
    const key = stringField(body, 'key')
    if (body.scope === undefined) {
      json(res, 200, { capability: await runtime.capabilities.disable(key) })
      return
    }
    if (body.scope !== 'global' && body.scope !== 'session' && body.scope !== 'project') {
      throw new HttpError(400, 'scope must be global, session or project')
    }
    const id = typeof body.id === 'string' && body.id.trim() !== '' ? body.id.trim() : undefined
    json(res, 200, { capability: await runtime.capabilities.disable(key, { kind: body.scope, id }) })
    return
  }
  if (path === '/market/import' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'project import requires explicit confirmation')
    const key = stringField(body, 'key')
    const alias = typeof body.alias === 'string' && body.alias.trim() !== '' ? body.alias.trim() : undefined
    json(res, 200, await runtime.capabilities.importToProject(key, { alias }))
    return
  }
  if (path === '/market/lock' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'project lock requires explicit confirmation')
    json(res, 200, await runtime.capabilities.lockProject())
    return
  }
  if (path === '/market/sources' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'adding a market source requires explicit confirmation')
    const source = parseSourceConfig(body.source)
    json(res, 201, { config: await runtime.market.addSource(source) })
    return
  }
  if (path === '/market/sources/remove' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'removing a market source requires explicit confirmation')
    const id = stringField(body, 'id')
    const installed = await runtime.capabilities.installedSourceIds()
    if (installed.includes(id)) {
      throw new MarketError('market.source_in_use', `uninstall capabilities from source ${id} before removing it`)
    }
    json(res, 200, { config: await runtime.market.removeSource(id) })
    return
  }
  if (path === '/market/events' && method === 'GET') {
    json(res, 200, { events: await runtime.market.events(50) })
    return
  }
  if (path === '/ecosystem/candidates' && method === 'GET') {
    const candidates: Record<string, unknown>[] = []
    try {
      const candidate = await discoverRelease('cli', { network: runtime.network })
      candidates.push({
        kind: 'runtime',
        component: 'cli',
        tag: candidate.tag,
        version: candidate.tag.replace(/^v/, ''),
        prerelease: candidate.prerelease,
        platform: candidate.platform,
        asset: candidate.assetName,
        sha256: candidate.assetSha256,
        source_sha: candidate.sourceSha,
        browser_url: candidate.browserUrl,
      })
    } catch (error) {
      candidates.push({ kind: 'runtime', component: 'cli', error: error instanceof Error ? error.message : String(error) })
    }
    try {
      const index = await runtime.market.refresh({ force: true })
      for (const entry of index.entries.filter(candidate => candidate.kind === 'tool')) {
        candidates.push({
          kind: 'tool',
          key: entry.key,
          id: entry.id,
          name: entry.name,
          tag: entry.version,
          version: entry.version,
          channel: entry.channel,
          platform: entry.platform,
          asset: entry.asset.name,
          sha256: entry.asset.sha256,
          source_sha: entry.source_sha,
          source_id: entry.source_id,
          source_label: entry.source_label,
          browser_url: entry.browser_url,
          availability: entry.availability,
        })
      }
    } catch (error) {
      candidates.push({ kind: 'market', error: error instanceof Error ? error.message : String(error) })
    }
    json(res, 200, { candidates })
    return
  }
  if (path === '/ecosystem/tool-install-release' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'tool installation requires explicit confirmation')
    const key = stringField(body, 'key')
    json(res, 200, await runtime.capabilities.install(key))
    return
  }
  if (path === '/ecosystem/project-check' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'project lock check requires explicit confirmation')
    const cli = await runtime.cli()
    if (!cli) throw new HttpError(409, 'no Marqdo CLI is installed; install a trusted runtime first')
    const run = await runProcess(cli.bin, ['sync', '--locked', '--json'], {
      cwd: runtime.workspace,
      limits: { timeoutMs: 60_000, maxOutputBytes: 1024 * 1024 },
    })
    let parsed: unknown = null
    try {
      parsed = run.stdout.trim() === '' ? null : JSON.parse(run.stdout)
    } catch {
      parsed = null
    }
    json(res, 200, {
      ok: run.exitCode === 0 && parsed !== null,
      exit_code: run.exitCode,
      timed_out: run.timedOut,
      result: parsed,
      stdout: run.stdout.slice(0, 4000),
      stderr: run.stderr.slice(0, 4000),
    })
    return
  }
  if (path === '/ecosystem/install' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'install requires explicit confirmation')
    const version = typeof body.version === 'string' && body.version.trim() !== '' ? body.version.trim() : undefined
    const result = await runtime.ecosystem.install({ version })
    json(res, 200, {
      environment: result.environment,
      previous: result.previous,
      candidate: {
        tag: result.candidate.tag,
        asset: result.candidate.assetName,
        sha256: result.candidate.assetSha256,
        ci: result.candidate.ci,
      },
    })
    return
  }
  if (path === '/ecosystem/tool-install' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'tool install requires explicit confirmation')
    const relativePath = stringField(body, 'path')
    if (isAbsolute(relativePath)) throw new HttpError(400, 'tool path must be workspace-relative')
    const absolute = join(runtime.workspace, relativePath)
    const rel = relative(runtime.workspace, absolute)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new HttpError(400, 'tool path escapes the workspace')
    json(res, 200, await runtime.ecosystem.installTool(absolute))
    return
  }
  if (path === '/ecosystem/tool-remove' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'tool removal requires explicit confirmation')
    const command = stringField(body, 'command')
    json(res, 200, { command, output: await runtime.ecosystem.removeTool(command) })
    return
  }
  if (path === '/ecosystem/rollback' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'rollback requires explicit confirmation')
    json(res, 200, await runtime.ecosystem.rollback())
    return
  }
  if (path === '/ecosystem/cleanup' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'cleanup requires explicit confirmation')
    json(res, 200, await runtime.ecosystem.cleanup())
    return
  }
  if (path === '/ecosystem/pins' && method === 'GET') {
    json(res, 200, { pins: await runtime.ecosystem.sessionPins() })
    return
  }
  if (path === '/ecosystem/pins' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'pinning a session environment requires explicit confirmation')
    const sessionId = stringField(body, 'session_id')
    const environmentId = typeof body.environment_id === 'string' && body.environment_id.trim() !== ''
      ? body.environment_id.trim()
      : undefined
    const pin = await runtime.ecosystem.pinSession(sessionId, {
      ...(environmentId === undefined ? {} : { environmentId }),
    })
    json(res, 200, { pin })
    return
  }
  if (path === '/ecosystem/pins/release' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'releasing a session environment pin requires explicit confirmation')
    const sessionId = stringField(body, 'session_id')
    json(res, 200, await runtime.ecosystem.releaseSession(sessionId))
    return
  }
  if (path === '/runs' && method === 'GET') {
    json(res, 200, { runs: await runtime.evidence.list(runtime.workspace, 50) })
    return
  }
  if (path === '/scopes' && method === 'GET') {
    const sessionId = url.searchParams.get('session_id') ?? undefined
    json(res, 200, {
      scopes: await runtime.scopes.list({
        ...(sessionId === undefined || sessionId === '' ? {} : { sessionId }),
      }),
    })
    return
  }
  const scopeCloseMatch = /^\/scopes\/([A-Za-z0-9._-]+)\/close$/.exec(path)
  if (scopeCloseMatch && method === 'POST') {
    const stepId = scopeCloseMatch[1]
    if (stepId === undefined) throw new HttpError(400, 'missing step id')
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'closing a scoped step requires explicit confirmation')
    const status = body.status === 'completed' ? 'completed' : 'cancelled'
    const reason = typeof body.reason === 'string' ? body.reason : undefined
    json(res, 200, { scope: await runtime.scopes.close(stepId, status, reason) })
    return
  }
  const candidateMatch = /^\/runs\/([A-Za-z0-9._-]+)\/candidate$/.exec(path)
  if (candidateMatch && method === 'POST') {
    const runId = candidateMatch[1]
    if (runId === undefined) throw new HttpError(400, 'missing run id')
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'saving an outcome requires explicit confirmation')
    const record = await runtime.evidence.read(runId, runtime.workspace)
    if (!record) throw new HttpError(404, 'unknown run')
    if (record.status !== 'completed') throw new HttpError(409, 'only a completed run can become an outcome')
    if (record.freshness !== 'fresh') throw new HttpError(409, 'the run evidence is stale; re-check and re-run before saving')
    const saved = await runtime.knowledge.saveOutcome({
      title: stringField(body, 'title'),
      applicability: stringField(body, 'applicability'),
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      source: {
        document: record.document,
        documentDigest: record.document_digest,
        analysisDigest: record.analysis_digest,
        functionName: record.function_name,
        runId: record.run_id,
        evidenceId: record.run_id,
        valueRender: record.result.value_render,
        mode: record.mode,
        environmentId: record.environment_id,
      },
    })
    json(res, 201, {
      collection: saved.collection.id,
      source: saved.imported[0]?.relPath ?? null,
      digest: saved.imported[0]?.digest ?? null,
      executable: 'none',
    })
    return
  }
  const runMatch = /^\/runs\/([A-Za-z0-9._-]+)$/.exec(path)
  if (runMatch && method === 'GET') {
    const runId = runMatch[1]
    if (runId === undefined) throw new HttpError(400, 'missing run id')
    const record = await runtime.evidence.read(runId, runtime.workspace)
    if (!record) throw new HttpError(404, 'unknown run')
    json(res, 200, { run: record })
    return
  }
  if (path === '/bootstrap' && method === 'GET') {
    json(res, 200, {
      state: await runtime.bootstrap.state(),
      default_channel: defaultBootstrapChannel(),
      offline: runtime.network.config.offline,
    })
    return
  }
  if (path === '/bootstrap' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'bootstrap requires explicit confirmation')
    let channel: 'stable' | 'beta' | undefined
    if (body.channel !== undefined) {
      if (body.channel !== 'stable' && body.channel !== 'beta') throw new HttpError(400, 'channel must be stable or beta')
      channel = body.channel
    }
    const offline = typeof body.offline === 'string' && body.offline.trim() !== '' ? body.offline.trim() : undefined
    if (offline !== undefined && !isAbsolute(offline)) throw new HttpError(400, 'offline directory must be absolute')
    const live = runtime.bootstrap.live()
    if (live?.status === 'running') {
      json(res, 202, { state: live })
      return
    }
    void runtime.bootstrap.run({
      ...(channel === undefined ? {} : { channel }),
      ...(offline === undefined ? {} : { offline }),
      ...(body.force === true ? { force: true } : {}),
    }).catch(() => undefined)
    await new Promise(resolve => setTimeout(resolve, 50))
    json(res, 202, { state: await runtime.bootstrap.state() })
    return
  }
  if (path === '/bootstrap/repair' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'repair requires explicit confirmation')
    json(res, 200, await runtime.bootstrap.repair())
    return
  }
  if (path === '/update' && method === 'GET') {
    json(res, 200, await runtime.updater.state())
    return
  }
  if (path === '/update/check' && method === 'POST') {
    const body = await readJson(req)
    let channel: 'stable' | 'beta' | undefined
    if (body.channel !== undefined) {
      if (body.channel !== 'stable' && body.channel !== 'beta') throw new HttpError(400, 'channel must be stable or beta')
      channel = body.channel
    }
    json(res, 200, await runtime.updater.check({
      ...(channel === undefined ? {} : { channel }),
      ...(body.force === true ? { force: true } : {}),
    }))
    return
  }
  if (path === '/update/plan' && method === 'POST') {
    const body = await readJson(req)
    let channel: 'stable' | 'beta' | undefined
    if (body.channel !== undefined) {
      if (body.channel !== 'stable' && body.channel !== 'beta') throw new HttpError(400, 'channel must be stable or beta')
      channel = body.channel
    }
    const version = typeof body.version === 'string' && body.version.trim() !== '' ? body.version.trim() : undefined
    json(res, 200, await runtime.updater.plan({
      ...(channel === undefined ? {} : { channel }),
      ...(version === undefined ? {} : { version }),
    }))
    return
  }
  if (path === '/update/install' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'update installation requires explicit confirmation')
    const version = typeof body.version === 'string' && body.version.trim() !== '' ? body.version.trim() : undefined
    const plan = typeof body.plan === 'string' && body.plan.trim() !== '' ? body.plan.trim() : undefined
    json(res, 200, await runtime.updater.install({
      confirm: true,
      ...(version === undefined ? {} : { version }),
      ...(plan === undefined ? {} : { plan }),
    }))
    return
  }
  if (path === '/update/rollback' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'rollback requires explicit confirmation')
    json(res, 200, await runtime.updater.rollback({ confirm: true }))
    return
  }
  if (path === '/update/reconcile' && method === 'POST') {
    const body = await readJson(req)
    let channel: 'stable' | 'beta' | undefined
    if (body.channel !== undefined) {
      if (body.channel !== 'stable' && body.channel !== 'beta') throw new HttpError(400, 'channel must be stable or beta')
      channel = body.channel
    }
    json(res, 200, await runtime.updater.reconcile({
      ...(body.check === true ? { check: true } : {}),
      ...(channel === undefined ? {} : { channel }),
      ...(body.force === true ? { force: true } : {}),
    }))
    return
  }
  if (path === '/update/notification' && method === 'POST') {
    const body = await readJson(req)
    const status = body.status
    if (status !== 'seen' && status !== 'dismissed') throw new HttpError(400, 'status must be seen or dismissed')
    const id = typeof body.id === 'string' && body.id.trim() !== '' ? body.id.trim() : undefined
    json(res, 200, await runtime.updater.acknowledgeNotification({
      status,
      ...(id === undefined ? {} : { id }),
    }))
    return
  }
  if (path === '/network' && method === 'GET') {
    const config = runtime.network.config
    json(res, 200, {
      config: {
        offline: config.offline,
        release_authority: config.releaseAuthority,
        issue_endpoint: config.issueEndpoint,
        proxy_https: config.proxy.https !== null,
        proxy_http: config.proxy.http !== null,
        no_proxy_entries: config.proxy.noProxy.length,
        mirrors: Object.entries(config.mirrors).map(([purpose, base]) => `${purpose}=${base}`),
        allowed_hosts: config.allowedHosts,
        allow_loopback: config.allowLoopback,
        allow_private: config.allowPrivate,
      },
      recent: await runtime.network.recentAudit(20),
    })
    return
  }
  if (path === '/network/check' && method === 'POST') {
    const probes = []
    for (const purpose of NETWORK_PURPOSES) probes.push(await runtime.network.probe(purpose))
    json(res, 200, { offline: runtime.network.config.offline, probes })
    return
  }
  if (path === '/reports' && method === 'GET') {
    const limit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10)
    json(res, 200, { reports: await runtime.diagnostics.list(Number.isFinite(limit) ? limit : 50) })
    return
  }
  const reportMatch = /^\/reports\/([0-9A-Za-z][0-9A-Za-z._-]{0,127})(\/([a-z]+))?$/.exec(path)
  if (reportMatch) {
    const reportId = reportMatch[1]
    if (reportId === undefined) throw new HttpError(400, 'missing report id')
    const action = reportMatch[3] ?? ''
    if (action === '' && method === 'GET') {
      const report = await runtime.diagnostics.read(reportId)
      if (report === null) throw new HttpError(404, 'unknown report')
      json(res, 200, { report })
      return
    }
    if (action === '' && method === 'DELETE') {
      await runtime.diagnostics.delete(reportId)
      json(res, 200, { deleted: reportId })
      return
    }
    if (action === 'preview' && method === 'GET') {
      json(res, 200, await runtime.diagnostics.preview(reportId))
      return
    }
    if (action === 'queue' && method === 'POST') {
      const body = await readJson(req)
      if (body.confirm !== true) throw new HttpError(400, 'queueing requires explicit confirmation')
      json(res, 200, { report: await runtime.diagnostics.queue(reportId) })
      return
    }
    if (action === 'submit' && method === 'POST') {
      const body = await readJson(req, 2 * 1024 * 1024)
      if (body.confirm !== true) throw new HttpError(400, 'submission requires explicit confirmation')
      let tokenSaved = false
      if (typeof body.token === 'string' && body.token.trim() !== '') {
        await runtime.diagnostics.saveToken(body.token)
        tokenSaved = true
      }
      const attachments = Array.isArray(body.attachments)
        ? body.attachments.filter((value): value is string => typeof value === 'string')
        : undefined
      const result = await runtime.diagnostics.submit(reportId, {
        confirm: true,
        ...(typeof body.repository === 'string' && body.repository.trim() !== '' ? { repository: body.repository.trim() } : {}),
        ...(typeof body.title === 'string' && body.title.trim() !== '' ? { title: body.title } : {}),
        ...(typeof body.body === 'string' && body.body.trim() !== '' ? { body: body.body } : {}),
        ...(attachments === undefined ? {} : { attachments }),
        ...(body.offline === true ? { offline: true } : {}),
      })
      json(res, 200, { result, token_saved: tokenSaved })
      return
    }
  }
  if (path === '/dev/inspect' && method === 'GET') {
    const dir = url.searchParams.get('path') ?? undefined
    const rawKind = url.searchParams.get('kind') ?? undefined
    const kind = rawKind === 'tool' || rawKind === 'std' || rawKind === 'ext' || rawKind === 'app' ? rawKind : undefined
    json(res, 200, await runtime.dev.check({ relativeDir: dir, kind, runCliChecks: false }))
    return
  }
  if (path === '/dev/verify' && method === 'POST') {
    const body = await readJson(req)
    const dir = typeof body.path === 'string' && body.path.trim() !== '' ? body.path.trim() : undefined
    const rawKind = typeof body.kind === 'string' ? body.kind : undefined
    const kind: ComponentKind | undefined = rawKind === 'tool' || rawKind === 'std' || rawKind === 'ext' || rawKind === 'app' ? rawKind : undefined
    json(res, 200, await runtime.dev.verify({ relativeDir: dir, kind }))
    return
  }
  if (path === '/dev/scaffold' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'scaffolding requires explicit confirmation')
    const rawKind = stringField(body, 'kind')
    if (rawKind !== 'tool' && rawKind !== 'std' && rawKind !== 'ext' && rawKind !== 'app') {
      throw new HttpError(400, 'kind must be tool, std, ext, or app')
    }
    const name = stringField(body, 'name')
    const directory = typeof body.directory === 'string' && body.directory.trim() !== '' ? body.directory.trim() : undefined
    const description = typeof body.description === 'string' && body.description.trim() !== '' ? body.description.trim() : undefined
    const domain = typeof body.domain === 'string' && body.domain.trim() !== '' ? body.domain.trim() : undefined
    json(res, 201, await runtime.dev.scaffold({ kind: rawKind, name, directory, description, domain }))
    return
  }
  if (path === '/project-knowledge/status' && method === 'GET') {
    json(res, 200, {
      tool: await runtime.projectKnowledge.toolStatus(),
      scopes: await runtime.projectKnowledge.scopes(),
      outcomes: await runtime.projectKnowledge.auditOutcomes(),
    })
    return
  }
  if (path === '/project-knowledge/check' && method === 'GET') {
    const scope = url.searchParams.get('scope') ?? undefined
    json(res, 200, await runtime.projectKnowledge.check({ scope }))
    return
  }
  if (path === '/project-knowledge/compile' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'compiling project knowledge requires explicit confirmation')
    const scope = typeof body.scope === 'string' && body.scope.trim() !== '' ? body.scope.trim() : undefined
    json(res, 200, await runtime.projectKnowledge.compile({ scope, rebuild: body.rebuild === true }))
    return
  }
  if (path === '/project-knowledge/query' && method === 'GET') {
    const q = url.searchParams.get('q') ?? ''
    if (q.trim() === '') throw new HttpError(400, 'missing q')
    const scope = url.searchParams.get('scope') ?? undefined
    const kind = url.searchParams.get('kind') ?? undefined
    const relation = url.searchParams.get('relation') ?? undefined
    const reverse = url.searchParams.get('reverse') === '1' || url.searchParams.get('reverse') === 'true'
    const exact = url.searchParams.get('exact') === '1' || url.searchParams.get('exact') === 'true'
    const snapshot = url.searchParams.get('snapshot') === '1' || url.searchParams.get('snapshot') === 'true'
    const rawDepth = url.searchParams.get('depth')
    const depth = rawDepth !== null && rawDepth !== '' ? Number.parseInt(rawDepth, 10) : undefined
    const rawLimit = url.searchParams.get('limit')
    const limit = rawLimit !== null && rawLimit !== '' ? Number.parseInt(rawLimit, 10) : undefined
    const rawSlice = url.searchParams.get('slice')
    const slice = rawSlice === 'document' || rawSlice === 'execution' || rawSlice === 'hybrid' ? rawSlice : undefined
    json(res, 200, await runtime.projectKnowledge.query({
      scope,
      query: q,
      kind,
      relation,
      reverse,
      exact,
      snapshot,
      depth: Number.isFinite(depth) ? depth : undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
      slice,
    }))
    return
  }
  if (path === '/project-knowledge/links' && method === 'GET') {
    const docPath = url.searchParams.get('path') ?? ''
    if (docPath.trim() === '') throw new HttpError(400, 'missing path')
    const scope = url.searchParams.get('scope') ?? undefined
    json(res, 200, await runtime.projectKnowledge.documentLinks({ scope, path: docPath }))
    return
  }
  if (path === '/project-knowledge/save-outcome' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'saving a reviewed outcome requires explicit confirmation')
    const runId = stringField(body, 'run_id')
    const title = stringField(body, 'title')
    const applicability = stringField(body, 'applicability')
    const ruleSource = typeof body.rule_source === 'string' && body.rule_source.trim() !== '' ? body.rule_source.trim() : undefined
    const notes = typeof body.notes === 'string' && body.notes.trim() !== '' ? body.notes.trim() : undefined
    json(res, 201, await runtime.projectKnowledge.saveReviewedOutcome({ runId, title, applicability, ruleSource, notes }))
    return
  }
  if (path === '/project-knowledge/outcomes' && method === 'GET') {
    json(res, 200, { outcomes: await runtime.projectKnowledge.auditOutcomes() })
    return
  }
  if (path === '/function-tools' && method === 'GET') {
    json(res, 200, await runtime.functionTools.project())
    return
  }
  if (path === '/function-tools' && method === 'POST') {
    const body = await readJson(req)
    if (body.confirm !== true) throw new HttpError(400, 'updating function tool projection requires explicit confirmation')
    const enabled = body.enabled === true
    const documents = Array.isArray(body.documents)
      ? body.documents.filter((item): item is string => typeof item === 'string')
      : []
    const maxTools = typeof body.maxTools === 'number' ? body.maxTools : undefined
    await runtime.functionTools.writeConfig({ enabled, documents, maxTools })
    json(res, 200, await runtime.functionTools.project())
    return
  }
  if (path === '/document' && method === 'GET') {
    const documentPath = url.searchParams.get('path') ?? ''
    if (documentPath === '') throw new HttpError(400, 'missing path')
    const checked = await runtime.check(documentPath)
    json(res, 200, {
      path: documentPath,
      source_digest: checked.sourceDigest,
      analysis_digest: checked.analysis.digest,
      diagnostics: checked.analysis.diagnostics,
      functions: checked.analysis.functions,
      units: checked.analysis.modules.flatMap(module => module.units),
    })
    return
  }
  throw new HttpError(404, 'unknown endpoint')
}

/**
 * Register a direct-loopback owner credential provider so local single-user
 * visits to `127.0.0.1` enter the main shell pane directly instead of stopping
 * at the remote-pairing screen. Non-loopback bindings, proxied requests,
 * cross-site requests and `MQDH_REQUIRE_LOOPBACK_TOKEN=1` continue requiring
 * Token/Remote authentication.
 */
function registerLoopbackAuth(ctx: Context): void {
  ctx.inject(['connection', 'connection.authentication'], (authCtx) => {
    const connection = authCtx.get('connection') as {
      createPeer(options: { readonly principal: { readonly kind: 'owner' } }): unknown
    } | undefined
    const authentication = authCtx.get('connection.authentication') as {
      register(provider: {
        authenticate(request: LoopbackAuthRequest): unknown
      }): () => Promise<void>
    } | undefined
    if (!connection || !authentication) return
    const peer = connection.createPeer({ principal: { kind: 'owner' } })
    authentication.register({
      authenticate(request) {
        const webServer = authCtx.get('webServer') as { readonly host?: string } | undefined
        return isDirectLoopbackRequest(request, webServer?.host) ? peer : undefined
      },
    })
  })
}

/** Register the workbench and its API over the DSH web server. */
export function apply(ctx: Context, config: { trustedHosts?: readonly string[] | undefined; bindHost?: string | undefined } = {}): void {
  const runtime = ctx.get('mqdhRuntime') as MdhRuntime | undefined
  if (!runtime) throw new Error('mqdh-web requires mqdhRuntime')
  registerRoutes(ctx, runtime, { trustedHosts: config.trustedHosts ?? [], bindHost: config.bindHost })
  registerLoopbackAuth(ctx)
  // Automatically prepare the verified Marqdo Runtime on first launch unless
  // explicitly disabled (`MQDH_AUTO_BOOTSTRAP=0`) or running offline without an archive.
  void runtime.bootstrap.maybeAutoStart().catch(() => undefined)
}
