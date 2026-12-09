/** View embedded manifest validation and package file safety. */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { digestFile } from '../src/core/fsx.ts'
import { ensureMdhHome } from '../src/core/home.ts'
import { MarqdoCli } from '../src/execution/cli.ts'
import {
  assertPackagePath, parseViewManifest, validateViewManifest, verifyPackageFiles,
} from '../src/reader/contract.ts'
import { contentTypeOf, ReaderService } from '../src/reader/service.ts'
import { READER_ERROR, ReaderError } from '../src/reader/errors.ts'

const hex = (char: string): string => char.repeat(64)

/** Build one valid View embedded manifest. */
function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base = {
    schema: 'marqdo.view-export',
    schema_version: 1,
    mode: 'embedded',
    theme: 'dark',
    executed: false,
    requires: { markdown_profile: 'marqdo.md.v1', marqdo: '>=3.1.1-beta.2,<4.0.0', protocols: ['marqdo.cli-tool', 'marqdo.analysis', 'marqdo.observation'] },
    producers: {
      view: { name: 'marqdo-view', version: '0.3.0', binary_sha256: hex('a') },
      cli: { version: '3.0.0-rc.6', binary_sha256: hex('b') },
    },
    entry: {
      href: 'index.html#detail',
      file: 'index.html',
      heading_ids: ['detail', 'intro'],
      relative_path: 'doc.md',
      anchor: 'detail',
      sha256: hex('c'),
    },
    pages: [{
      source_sha256: hex('d'),
      source_status: 'static-ok',
      relative_path: 'doc.md',
      sha256: hex('c'),
    }],
    files: [{ path: 'index.html', sha256: hex('c') }],
    assets: [],
  }
  return { ...base, ...overrides }
}

/** Expected identities for the valid manifest. */
const expected = {
  sourceSha256: hex('d'),
  viewBinarySha256: hex('a'),
  cliBinarySha256: hex('b'),
  theme: 'dark' as const,
  anchor: 'detail',
  relativePath: 'doc.md',
}

/** Assert one reader failure code. */
function rejectCode(run: () => unknown, code: string): void {
  assert.throws(() => { run() }, (error: unknown) => error instanceof ReaderError && error.code === code)
}

void test('a View embedded manifest validates against exact source and producer identities', () => {
  const parsed = parseViewManifest(manifest())
  validateViewManifest(parsed, expected)
  assert.equal(parsed.mode, 'embedded')
  assert.equal(parsed.executed, false)
  assert.equal(parsed.entry.heading_ids[0], 'detail')
})

void test('View manifest identity mismatches fail closed', () => {
  const base = parseViewManifest(manifest())
  rejectCode(() => { validateViewManifest(base, { ...expected, sourceSha256: hex('f') }) }, READER_ERROR.sourceChanged)
  rejectCode(() => { validateViewManifest(base, { ...expected, viewBinarySha256: hex('f') }) }, READER_ERROR.manifestInvalid)
  rejectCode(() => { validateViewManifest(base, { ...expected, theme: 'light' }) }, READER_ERROR.manifestInvalid)
  rejectCode(() => { validateViewManifest(base, { ...expected, anchor: 'missing' }) }, READER_ERROR.manifestInvalid)
  rejectCode(() => { validateViewManifest(parseViewManifest(manifest({ executed: true })), expected) }, READER_ERROR.manifestInvalid)
  rejectCode(() => { validateViewManifest(parseViewManifest(manifest({ mode: 'site' })), expected) }, READER_ERROR.manifestInvalid)
})

void test('missing anchors and script assets in package manifests are rejected', () => {
  const noAnchor = parseViewManifest(manifest({
    entry: { href: 'index.html#detail', file: 'index.html', heading_ids: ['intro'], relative_path: 'doc.md', anchor: 'detail', sha256: hex('c') },
  }))
  rejectCode(() => { validateViewManifest(noAnchor, expected) }, READER_ERROR.anchorMissing)
  assert.throws(() => { parseViewManifest(manifest({ files: [{ path: 'assets/app.js', sha256: hex('c') }] })) }, ReaderError)
  assert.throws(() => { assertPackagePath('../escape', 'package file') }, ReaderError)
  assert.throws(() => { assertPackagePath('assets/app.js', 'package file') }, ReaderError)
})

void test('package file digests are verified against the manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-reader-'))
  await writeFile(join(root, 'index.html'), '<p>reader</p>')
  const parsed = parseViewManifest(manifest({
    entry: {
      href: 'index.html', file: 'index.html', heading_ids: [], relative_path: 'doc.md', anchor: null, sha256: hex('0'),
    },
    pages: [{ source_sha256: hex('d'), source_status: 'static-ok', relative_path: 'doc.md', sha256: hex('0') }],
    files: [{ path: 'index.html', sha256: hex('0') }],
  }))
  await assert.rejects(verifyPackageFiles(root, parsed), (error: unknown) => (
    error instanceof ReaderError && error.code === READER_ERROR.packageInvalid
  ))
})

void test('reader content types stay static-only', () => {
  assert.equal(contentTypeOf('index.html'), 'text/html; charset=utf-8')
  assert.equal(contentTypeOf('assets/reader.css'), 'text/css; charset=utf-8')
  assert.equal(contentTypeOf('assets/noto-math.woff2'), 'font/woff2')
  assert.equal(contentTypeOf('media/x.png'), 'image/png')
  assert.equal(contentTypeOf('media/x.js'), 'application/octet-stream')
})

void test('ReaderService bridges workspace and knowledge docs, verifies cached bytes, detects staleness, and degrades cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-reader-svc-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const workspace = join(root, 'workspace')
  const knowledgeRoot = join(root, 'knowledge')
  await mkdir(workspace, { recursive: true })
  await mkdir(knowledgeRoot, { recursive: true })

  const docPath = join(workspace, 'guide.mq.md')
  const knowPath = join(knowledgeRoot, 'notes.md')
  await writeFile(docPath, '# Guide\n\n## Details\n\nBody text.\n')
  await writeFile(knowPath, '# Notes\n\n## Summary\n\nStatic knowledge.\n')

  const fakeViewBin = join(root, 'marqdo-view')
  await writeFile(fakeViewBin, '#!/bin/sh\necho fake-view\n')
  const viewSha = (await digestFile(fakeViewBin)).slice('sha256:'.length)

  // Fake CLI that implements `view export ... --embed` without ever executing Marqdo code.
  const fakeCliBin = join(root, 'fake-marqdo.mjs')
  const invokedLog = join(root, 'invoked.log')
  const cliScript = `#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(invokedLog)}, args.join(' ') + '\\n')
if (args[0] !== 'view' || args[1] !== 'export') process.exit(2)
if (existsSync(${JSON.stringify(join(root, 'reject-embed'))})) {
  process.stderr.write("error: unexpected argument '--embed' found\\n")
  process.exit(2)
}
const rel = args[2]
const out = args[args.indexOf('--out') + 1]
const theme = args[args.indexOf('--theme') + 1]
const expectSha = args[args.indexOf('--expect-source-sha256') + 1]
const anchorIdx = args.indexOf('--anchor')
const anchor = anchorIdx !== -1 ? args[anchorIdx + 1] : null
if (anchor === 'missing-anchor') {
  process.stderr.write('error: unknown anchor heading missing-anchor\\n')
  process.exit(1)
}
mkdirSync(join(out, 'assets'), { recursive: true })
const html = Buffer.from('<!doctype html><html><body><h1 id="details">Rendered</h1></body></html>')
const css = Buffer.from('body { color: #111; }')
writeFileSync(join(out, 'index.html'), html)
writeFileSync(join(out, 'assets', 'theme.css'), css)
const sha = (b) => createHash('sha256').update(b).digest('hex')
const cliSha = sha(readFileSync(${JSON.stringify(fakeCliBin)}))
const htmlSha = sha(html)
const cssSha = sha(css)
const manifest = {
  schema: 'marqdo.view-export',
  schema_version: 1,
  mode: 'embedded',
  theme,
  executed: false,
  requires: { markdown_profile: 'marqdo.md.v1', marqdo: '>=3.1.1-beta.2,<4.0.0', protocols: ['marqdo.cli-tool', 'marqdo.analysis', 'marqdo.observation'] },
  producers: {
    view: { name: 'marqdo-view', version: '0.3.1', binary_sha256: ${JSON.stringify(viewSha)} },
    cli: { version: '3.0.0-rc.7', binary_sha256: cliSha },
  },
  entry: {
    href: anchor ? 'index.html#' + anchor : 'index.html',
    file: 'index.html',
    heading_ids: ['details', 'summary'],
    relative_path: rel,
    anchor,
    sha256: htmlSha,
  },
  pages: [{ source_sha256: expectSha, source_status: 'static-ok', relative_path: rel, sha256: htmlSha }],
  files: [{ path: 'index.html', sha256: htmlSha }],
  assets: [{ path: 'assets/theme.css', sha256: cssSha }],
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest))
`
  await writeFile(fakeCliBin, cliScript)
  await chmod(fakeCliBin, 0o755)

  let viewInstalled = false
  const reader = new ReaderService({
    layout,
    cli: async () => new MarqdoCli({ bin: fakeCliBin, workspace, tmp: layout.tmp, version: '3.0.0-rc.7' }),
    toolHome: async () => join(root, 'tool-home'),
    viewTool: async () => viewInstalled
      ? {
        command: 'view',
        version: '0.3.1',
        path: root,
        entrypoint: 'marqdo-view',
        binaryPath: fakeViewBin,
        binarySha256: viewSha,
        sourceSha: 'a'.repeat(40),
      }
      : undefined,
    workspace: () => workspace,
    knowledgeSource: async (collection, rel) => {
      if (collection !== 'col-1' || rel !== 'notes.md') return undefined
      return {
        kind: 'knowledge',
        collection,
        root: knowledgeRoot,
        relative: 'notes.md',
        absolute: knowPath,
        digest: await digestFile(knowPath),
        title: 'Notes',
      }
    },
  })

  // Missing View degrades cleanly and source fallback still works without View/CLI.
  assert.equal((await reader.status()).available, false)
  await assert.rejects(
    reader.open({ kind: 'workspace', path: 'guide.mq.md' }),
    (error: unknown) => error instanceof ReaderError && error.code === READER_ERROR.viewMissing,
  )
  const fallbackSource = await reader.source({ kind: 'workspace', path: 'guide.mq.md' })
  assert.match(fallbackSource.text, /# Guide/)

  // Install View and open both workspace .mq.md and knowledge .md through the single bridge.
  viewInstalled = true
  assert.equal((await reader.status()).available, true)

  const wsPkg = await reader.open({ kind: 'workspace', path: 'guide.mq.md', theme: 'dark', anchor: 'details' })
  assert.equal(wsPkg.cached, false)
  assert.equal(wsPkg.entry_href, 'index.html#details')
  assert.equal((await reader.packageFreshness(wsPkg.id)).freshness, 'fresh')

  // Second open hits cache.
  const wsCached = await reader.open({ kind: 'workspace', path: 'guide.mq.md', theme: 'dark', anchor: 'details' })
  assert.equal(wsCached.cached, true)
  assert.equal(wsCached.id, wsPkg.id)

  // Knowledge document reuses the same bridge & View artifact.
  const knowPkg = await reader.open({ kind: 'knowledge', collection: 'col-1', path: 'notes.md', theme: 'light', anchor: 'summary' })
  assert.equal(knowPkg.view.binary_sha256, wsPkg.view.binary_sha256)
  assert.equal(knowPkg.entry_href, 'index.html#summary')

  // Serving static files succeeds and tampered cached bytes fail closed.
  const htmlFile = await reader.packageFile(wsPkg.id, 'index.html')
  assert.equal(htmlFile.contentType, 'text/html; charset=utf-8')
  const cssFile = await reader.packageFile(wsPkg.id, 'assets/theme.css')
  assert.equal(cssFile.contentType, 'text/css; charset=utf-8')
  await assert.rejects(
    reader.packageFile(wsPkg.id, 'unlisted.html'),
    (error: unknown) => error instanceof ReaderError && error.code === READER_ERROR.packageInvalid,
  )
  await writeFile(join(layout.readerPackages, wsPkg.id, 'index.html'), '<script>alert(1)</script>')
  await assert.rejects(
    reader.packageFile(wsPkg.id, 'index.html'),
    (error: unknown) => error instanceof ReaderError && error.code === READER_ERROR.packageInvalid,
  )

  // Symlink planted inside cache is rejected.
  await symlink('/etc/hosts', join(layout.readerPackages, knowPkg.id, 'assets', 'evil.css')).catch(() => undefined)
  await assert.rejects(
    reader.packageFile(knowPkg.id, 'assets/evil.css'),
    (error: unknown) => error instanceof ReaderError && error.code === READER_ERROR.packageInvalid,
  )

  // Modifying source marks previous cached package stale and yields a new cache id on open.
  await writeFile(docPath, '# Guide\n\n## Details\n\nUpdated body.\n')
  assert.equal((await reader.packageFreshness(wsPkg.id)).freshness, 'stale')
  const wsUpdated = await reader.open({ kind: 'workspace', path: 'guide.mq.md', theme: 'dark', anchor: 'details' })
  assert.notEqual(wsUpdated.id, wsPkg.id)
  assert.equal(wsUpdated.cached, false)

  // Missing anchor and unsupported --embed produce distinct structured codes.
  await assert.rejects(
    reader.open({ kind: 'workspace', path: 'guide.mq.md', anchor: 'missing-anchor' }),
    (error: unknown) => error instanceof ReaderError && error.code === READER_ERROR.anchorMissing,
  )
  await writeFile(join(root, 'reject-embed'), '1')
  await assert.rejects(
    reader.open({ kind: 'workspace', path: 'guide.mq.md', force: true }),
    (error: unknown) => error instanceof ReaderError && error.code === READER_ERROR.embedUnsupported,
  )

  // Verify no execution (`run` / `call`) ever occurred.
  const log = await import('node:fs/promises').then(fs => fs.readFile(invokedLog, 'utf8'))
  assert.doesNotMatch(log, /\b(run|call)\b/)
  assert.ok(createHash('sha256').update(log).digest('hex').length === 64)
})
