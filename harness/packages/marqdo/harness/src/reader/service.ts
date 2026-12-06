/**
 * Read-only View reader bridge.
 *
 * One bridge runs the installed View Tool's public `export --embed` command,
 * validates the resulting package manifest and producer identities, caches the
 * package by source/Tool/theme identity and serves package files for a
 * sandboxed same-origin iframe. The bridge never renders Markdown, copies View
 * CSS or executes the document.
 *
 * @module @marqdo/mqdh-harness/reader/service
 */

import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import { dirname, extname, join, relative as relativePath } from 'node:path'
import { digestBytes, digestFile, isDirectory, isFile, isWithin, readJson, writeJsonAtomic } from '../core/fsx.ts'
import type { MdhLayout } from '../core/home.ts'
import { withLock } from '../core/lock.ts'
import { runProcess } from '../core/process.ts'
import type { MarqdoCli } from '../execution/cli.ts'
import { resolveDocument } from '../workspace.ts'
import {
  assertPackagePath, parseViewManifest, validateViewManifest, verifyPackageFiles,
} from './contract.ts'
import type {
  ReaderPackage, ReaderPackageFile, ReaderPackageMeta, ReaderRequest, ReaderSource, ReaderTheme,
  ReaderViewTool, ViewManifest,
} from './contract.ts'
import { READER_ERROR, ReaderError } from './errors.ts'

/** Reader bridge dependencies. */
export interface ReaderServiceOptions {
  readonly layout: MdhLayout
  readonly cli: () => Promise<MarqdoCli | undefined>
  readonly toolHome: () => Promise<string | undefined>
  readonly viewTool: () => Promise<ReaderViewTool | undefined>
  readonly workspace: () => string
  readonly knowledgeSource: (collection: string, path: string) => Promise<ReaderSource | undefined>
}

/** Reader availability projection. */
export interface ReaderStatus {
  readonly available: boolean
  readonly view: {
    readonly version: string | null
    readonly path: string
    readonly binary_sha256: string
    readonly source_sha: string | null
  } | null
  readonly cli: { readonly version: string | null } | null
  readonly error: string | null
}

/** Project source text result. */
export interface ReaderSourceText {
  readonly kind: 'workspace' | 'knowledge'
  readonly collection: string | null
  readonly path: string
  readonly digest: string
  readonly text: string
  readonly truncated: boolean
}

/** One served package file. */
export interface ReaderPackageFileBody {
  readonly path: string
  readonly contentType: string
  readonly body: Buffer
}

/** The reader bridge. */
export class ReaderService {
  readonly #layout: MdhLayout
  readonly #cli: ReaderServiceOptions['cli']
  readonly #toolHome: ReaderServiceOptions['toolHome']
  readonly #viewTool: ReaderServiceOptions['viewTool']
  readonly #workspace: ReaderServiceOptions['workspace']
  readonly #knowledgeSource: ReaderServiceOptions['knowledgeSource']

  constructor(options: ReaderServiceOptions) {
    this.#layout = options.layout
    this.#cli = options.cli
    this.#toolHome = options.toolHome
    this.#viewTool = options.viewTool
    this.#workspace = options.workspace
    this.#knowledgeSource = options.knowledgeSource
  }

  /** Read the current View/CLI availability without running either. */
  async status(): Promise<ReaderStatus> {
    const view = await this.#viewTool().catch(() => undefined)
    if (view === undefined) {
      return { available: false, view: null, cli: null, error: 'installed View Tool is required for the reader' }
    }
    const cli = await this.#cli().catch(() => undefined)
    return {
      available: cli !== undefined,
      view: {
        version: view.version,
        path: view.binaryPath,
        binary_sha256: view.binarySha256,
        source_sha: view.sourceSha,
      },
      cli: cli === undefined ? null : { version: cli.version ?? null },
      error: cli === undefined ? 'active Marqdo Runtime is required for the reader' : null,
    }
  }

  /** Resolve one workspace or knowledge source to its exact bytes and root. */
  async #source(request: ReaderRequest): Promise<ReaderSource> {
    if (request.kind === 'workspace') {
      const workspace = this.#workspace()
      let absolute: string
      try {
        absolute = await resolveDocument(workspace, request.path)
      } catch (error) {
        throw new ReaderError(READER_ERROR.sourceInvalid, error instanceof Error ? error.message : String(error))
      }
      const digest = await digestFile(absolute)
      return {
        kind: 'workspace',
        collection: null,
        root: workspace,
        relative: relativePath(workspace, absolute).split('\\').join('/'),
        absolute,
        digest,
        title: null,
      }
    }
    const collection = request.collection?.trim()
    if (collection === undefined || collection === '') {
      throw new ReaderError(READER_ERROR.sourceInvalid, 'knowledge reading requires a collection id')
    }
    const source = await this.#knowledgeSource(collection, request.path).catch(() => undefined)
    if (source === undefined) throw new ReaderError(READER_ERROR.knowledgeSourceMissing, `unknown knowledge source: ${collection}/${request.path}`)
    return source
  }

  /** Build the cache identity for one request. */
  #cacheId(source: ReaderSource, view: ReaderViewTool, cliSha256: string, theme: ReaderTheme, anchor: string | null): string {
    return createHash('sha256').update(JSON.stringify({
      schema: 1,
      kind: source.kind,
      collection: source.collection,
      root: source.root,
      relative: source.relative,
      source: source.digest,
      view: view.binarySha256,
      cli: cliSha256,
      theme,
      anchor,
    })).digest('hex')
  }

  /** Read valid cache metadata or return undefined. */
  async #cachedMeta(
    id: string,
    source: ReaderSource,
    view: ReaderViewTool,
    theme: ReaderTheme,
    anchor: string | null,
  ): Promise<ReaderPackageMeta | undefined> {
    const raw = await readJson<unknown>(join(this.#layout.readerPackages, `${id}.json`)).catch(() => undefined)
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
    const record = raw as Record<string, unknown>
    if (record.schema !== 'marqdo.mqdh.reader-package' || record.schema_version !== 1) return undefined
    try {
      const meta = raw as ReaderPackageMeta
      if (meta.id !== id || meta.theme !== theme || meta.anchor !== anchor) return undefined
      if (meta.source.digest !== source.digest || meta.source.relative !== source.relative) return undefined
      if (meta.view.binary_sha256 !== view.binarySha256) return undefined
      if (!(await isDirectory(join(this.#layout.readerPackages, id)))) return undefined
      return meta
    } catch (error) {
      void error
      return undefined
    }
  }

  /** Render a cache hit. */
  #packageFromMeta(meta: ReaderPackageMeta, cached: boolean): ReaderPackage {
    return {
      id: meta.id,
      source: meta.source,
      theme: meta.theme,
      anchor: meta.anchor,
      entry_href: meta.entry.href,
      heading_ids: meta.entry.heading_ids,
      view: meta.view,
      cli: meta.cli,
      manifest_sha256: meta.manifest_sha256,
      created_at: meta.created_at,
      cached,
      package_url: `/mqdh/api/reader/package/${meta.id}/${meta.entry.href}`,
    }
  }

  /** Expand a View failure into a stable reader error. */
  #exportFailure(error: Error, anchor: string | null): ReaderError {
    const message = error.message.slice(0, 600)
    if (/unexpected argument.*--embed|unknown option.*--embed|unrecognized.*--embed/i.test(message)) {
      return new ReaderError(READER_ERROR.embedUnsupported, `installed View Tool does not support --embed; upgrade marqdo-view or switch to source view (${message})`)
    }
    if (anchor !== null && /anchor|heading/i.test(message)) return new ReaderError(READER_ERROR.anchorMissing, message)
    if (/source.*sha|expect-source|digest/i.test(message)) return new ReaderError(READER_ERROR.sourceChanged, message)
    return new ReaderError(READER_ERROR.exportFailed, message)
  }

  /**
   * Open one read-only package. A cache miss runs the installed View Tool with a
   * fixed argv; the document is statically checked, never executed.
   * @param request - source, theme and optional anchor.
   * @returns the validated package and its same-origin URL.
   */
  async open(request: ReaderRequest): Promise<ReaderPackage> {
    const theme: ReaderTheme = request.theme ?? 'light'
    const anchor = request.anchor?.trim() || null
    const view = await this.#viewTool()
    if (view === undefined) throw new ReaderError(READER_ERROR.viewMissing, 'install the View Tool to read documents')
    const cli = await this.#cli()
    if (cli === undefined) throw new ReaderError(READER_ERROR.cliMissing, 'install a Marqdo Runtime to read documents')
    const toolHome = await this.#toolHome()
    if (toolHome === undefined) throw new ReaderError(READER_ERROR.cliMissing, 'active Runtime has no Tool home')
    const cliSha256 = (await digestFile(cli.bin)).slice('sha256:'.length)
    const source = await this.#source(request)
    const sourceSha256 = source.digest.slice('sha256:'.length)
    const id = this.#cacheId(source, view, cliSha256, theme, anchor)
    return await withLock(join(this.#layout.reader, 'open.lock'), async () => {
      if (request.force !== true) {
        const cached = await this.#cachedMeta(id, source, view, theme, anchor)
        if (cached !== undefined) return this.#packageFromMeta(cached, true)
      }
      const output = join(this.#layout.readerStaging, `open-${id.slice(0, 12)}-${randomBytes(4).toString('hex')}`)
      await mkdir(dirname(output), { recursive: true, mode: 0o700 })
      try {
        const args = [
          'view', 'export', source.relative, '--out', output, '--embed',
          '--theme', theme, '--expect-source-sha256', sourceSha256,
          ...(anchor === null ? [] : ['--anchor', anchor]),
        ]
        const run = await runProcess(cli.bin, args, {
          cwd: source.root,
          env: { MARQDO_TOOL_HOME: toolHome },
          limits: { timeoutMs: 120_000, maxOutputBytes: 2 * 1024 * 1024 },
        })
        if (run.exitCode !== 0) {
          throw this.#exportFailure(new Error(run.stderr.trim() || run.stdout.trim() || `view export exited ${run.exitCode}`), anchor)
        }
        const manifestBytes = await readFile(join(output, 'manifest.json')).catch(() => undefined)
        if (manifestBytes === undefined) throw new ReaderError(READER_ERROR.manifestInvalid, 'View export produced no manifest.json')
        let raw: unknown
        try {
          raw = JSON.parse(manifestBytes.toString('utf8'))
        } catch {
          throw new ReaderError(READER_ERROR.manifestInvalid, 'View manifest is not valid JSON')
        }
        const manifest = parseViewManifest(raw)
        validateViewManifest(manifest, {
          sourceSha256,
          viewBinarySha256: view.binarySha256,
          cliBinarySha256: cliSha256,
          theme,
          anchor,
          relativePath: source.relative,
        })
        const files = await verifyPackageFiles(output, manifest)
        const packageRoot = join(this.#layout.readerPackages, id)
        await rm(packageRoot, { recursive: true, force: true })
        await rename(output, packageRoot)
        const meta: ReaderPackageMeta = {
          schema: 'marqdo.mqdh.reader-package',
          schema_version: 1,
          id,
          created_at: new Date().toISOString(),
          source: {
            kind: source.kind,
            collection: source.collection,
            relative: source.relative,
            digest: source.digest,
            title: source.title,
          },
          theme,
          anchor,
          entry: {
            href: manifest.entry.href,
            file: manifest.entry.file,
            heading_ids: manifest.entry.heading_ids,
            relative_path: manifest.entry.relative_path,
          },
          view: {
            version: view.version,
            binary_sha256: view.binarySha256,
            source_sha: view.sourceSha,
          },
          cli: { version: cli.version ?? null, binary_sha256: cliSha256 },
          manifest_sha256: digestBytes(manifestBytes).slice('sha256:'.length),
          files: files.filter(file => manifest.files.some(item => item.path === file.path)),
          assets: files.filter(file => manifest.assets.some(item => item.path === file.path)),
        }
        await writeJsonAtomic(join(this.#layout.readerPackages, `${id}.json`), meta, 0o600)
        return this.#packageFromMeta(meta, false)
      } catch (error) {
        await rm(output, { recursive: true, force: true }).catch(() => undefined)
        if (error instanceof ReaderError) throw error
        throw new ReaderError(READER_ERROR.exportFailed, error instanceof Error ? error.message : String(error))
      }
    })
  }

  /**
   * Read the selected source text without invoking View.
   * @param request - workspace or knowledge source.
   * @returns bounded UTF-8 source text and its digest.
   */
  async source(request: ReaderRequest): Promise<ReaderSourceText> {
    const source = await this.#source(request)
    const bytes = await readFile(source.absolute)
    const max = 256 * 1024
    const slice = bytes.byteLength > max ? bytes.subarray(0, max) : bytes
    return {
      kind: source.kind,
      collection: source.collection,
      path: source.relative,
      digest: source.digest,
      text: slice.toString('utf8'),
      truncated: bytes.byteLength > max,
    }
  }

  /**
   * Resolve one file of a cached package for the same-origin route.
   * @param id - package cache id.
   * @param path - package-relative path.
   * @returns the file body and content type.
   */
  async packageFile(id: string, path: string): Promise<ReaderPackageFileBody> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new ReaderError(READER_ERROR.packageInvalid, 'invalid reader package id')
    assertPackagePath(path, 'reader package path')
    const meta = await readJson<ReaderPackageMeta>(join(this.#layout.readerPackages, `${id}.json`))
    if (meta === undefined) throw new ReaderError(READER_ERROR.packageMissing, 'reader package is missing')
    const allowed = new Set([...meta.files.map(file => file.path), ...meta.assets.map(file => file.path), meta.entry.file])
    if (!allowed.has(path)) throw new ReaderError(READER_ERROR.packageInvalid, `file is not listed in the package manifest: ${path}`)
    const root = join(this.#layout.readerPackages, id)
    const target = join(root, path)
    if (!isWithin(root, target)) throw new ReaderError(READER_ERROR.packageInvalid, 'package path escapes its root')
    const info = await lstat(target).catch(() => undefined)
    if (info === undefined || !info.isFile() || info.isSymbolicLink()) throw new ReaderError(READER_ERROR.packageInvalid, 'package file is not a regular file')
    if (info.size > 16 * 1024 * 1024) throw new ReaderError(READER_ERROR.packageInvalid, 'package file is too large')
    const canonical = await realpath(target).catch(() => undefined)
    if (canonical === undefined || !isWithin(await realpath(root), canonical)) throw new ReaderError(READER_ERROR.packageInvalid, 'package file resolves outside its root')
    const body = await readFile(canonical)
    const declared = meta.files.find(file => file.path === path) ?? meta.assets.find(file => file.path === path)
    if (declared !== undefined) {
      const actualSha = digestBytes(body).slice('sha256:'.length)
      if (actualSha !== declared.sha256) {
        throw new ReaderError(READER_ERROR.packageInvalid, `cached package file digest mismatch: ${path}`)
      }
    }
    return { path, contentType: contentTypeOf(path), body }
  }

  /**
   * Check whether a cached package is still fresh against its current source.
   * Returns `stale` if the source was modified or deleted after export.
   */
  async packageFreshness(id: string): Promise<{ readonly freshness: 'fresh' | 'stale' | 'missing'; readonly detail: string }> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new ReaderError(READER_ERROR.packageInvalid, 'invalid reader package id')
    const meta = await readJson<ReaderPackageMeta>(join(this.#layout.readerPackages, `${id}.json`)).catch(() => undefined)
    if (meta === undefined) return { freshness: 'missing', detail: 'reader package is missing' }
    try {
      const current = await this.#source({
        kind: meta.source.kind,
        path: meta.source.relative,
        ...(meta.source.collection === null ? {} : { collection: meta.source.collection }),
      })
      if (current.digest !== meta.source.digest) {
        return { freshness: 'stale', detail: `source changed: now ${current.digest}` }
      }
      return { freshness: 'fresh', detail: 'source digest matches cached package' }
    } catch {
      return { freshness: 'stale', detail: 'source document is no longer available' }
    }
  }

  /** Whether one package file identity is already cached. */
  async cachedFile(id: string, path: string): Promise<ReaderPackageFile | undefined> {
    const meta = await readJson<ReaderPackageMeta>(join(this.#layout.readerPackages, `${id}.json`)).catch(() => undefined)
    return meta?.files.find(file => file.path === path) ?? meta?.assets.find(file => file.path === path)
  }

  /** Remove one cached package or all packages. */
  async clear(id?: string): Promise<void> {
    if (id === undefined) {
      await rm(this.#layout.readerPackages, { recursive: true, force: true })
      await mkdir(this.#layout.readerPackages, { recursive: true, mode: 0o700 })
      return
    }
    if (!/^[a-f0-9]{64}$/.test(id)) throw new ReaderError(READER_ERROR.packageInvalid, 'invalid reader package id')
    await rm(join(this.#layout.readerPackages, id), { recursive: true, force: true })
    await rm(join(this.#layout.readerPackages, `${id}.json`), { force: true })
  }

  /** Whether a package directory exists (used by tests and diagnostics). */
  async hasPackage(id: string): Promise<boolean> {
    return await isFile(join(this.#layout.readerPackages, `${id}.json`)) && await isDirectory(join(this.#layout.readerPackages, id))
  }

  /** Read a package manifest for diagnostics. */
  async manifest(id: string): Promise<ViewManifest | undefined> {
    const path = join(this.#layout.readerPackages, id, 'manifest.json')
    const parsed = await readJson<unknown>(path).catch(() => undefined)
    if (parsed === undefined) return undefined
    return parseViewManifest(parsed)
  }
}

/** Map package file extensions to response content types. */
export function contentTypeOf(path: string): string {
  switch (extname(path).toLowerCase()) {
    case '.html': return 'text/html; charset=utf-8'
    case '.css': return 'text/css; charset=utf-8'
    case '.svg': return 'image/svg+xml'
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    case '.ttf': return 'font/ttf'
    case '.otf': return 'font/otf'
    case '.woff': return 'font/woff'
    case '.woff2': return 'font/woff2'
    case '.txt': return 'text/plain; charset=utf-8'
    case '.md': return 'text/markdown; charset=utf-8'
    default: return 'application/octet-stream'
  }
}
