/** View embedded manifest validation and package file safety. */

import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  assertPackagePath, parseViewManifest, validateViewManifest, verifyPackageFiles,
} from '../src/reader/contract.ts'
import { contentTypeOf } from '../src/reader/service.ts'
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
    requires: { api_revision: 1, analysis: 3, observation: 1, markdown_profile: 'marqdo.md.v1' },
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
