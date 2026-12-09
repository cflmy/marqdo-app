/**
 * View embedded-export manifest validation.
 *
 * View is the only renderer and theme authority. MQDH checks the public
 * `marqdo.view-export` manifest, its producer digests, the selected source
 * digest and package file digests before serving the package in a sandboxed
 * same-origin frame.
 *
 * @module @marqdo/mqdh-harness/reader/contract
 */

import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { digestFile, isWithin } from '../core/fsx.ts'
import { READER_ERROR, ReaderError } from './errors.ts'

/** Reader theme selected by the user. */
export type ReaderTheme = 'light' | 'dark'

/** Source kind accepted by the bridge. */
export type ReaderSourceKind = 'workspace' | 'knowledge'

/** One requested reading surface. */
export interface ReaderRequest {
  readonly kind: ReaderSourceKind
  /** Workspace-relative path or knowledge source relative path. */
  readonly path: string
  /** Collection id for a knowledge source. */
  readonly collection?: string | undefined
  readonly theme?: ReaderTheme | undefined
  readonly anchor?: string | undefined
  readonly force?: boolean | undefined
}

/** Resolved source identity. */
export interface ReaderSource {
  readonly kind: ReaderSourceKind
  readonly collection: string | null
  readonly root: string
  readonly relative: string
  readonly absolute: string
  /** `sha256:<hex>` digest of the exact source bytes. */
  readonly digest: string
  readonly title: string | null
}

/** Installed View Tool identity from the active Runtime. */
export interface ReaderViewTool {
  readonly command: 'view'
  readonly version: string | null
  readonly path: string
  readonly entrypoint: string
  readonly binaryPath: string
  /** Bare lowercase hex SHA-256 of the View executable. */
  readonly binarySha256: string
  readonly sourceSha: string | null
}

/** One validated file of an embedded package. */
export interface ReaderPackageFile {
  readonly path: string
  readonly sha256: string
}

/** Cache metadata for one embedded package. */
export interface ReaderPackageMeta {
  readonly schema: 'marqdo.mqdh.reader-package'
  readonly schema_version: 1
  readonly id: string
  readonly created_at: string
  readonly source: {
    readonly kind: ReaderSourceKind
    readonly collection: string | null
    readonly relative: string
    readonly digest: string
    readonly title: string | null
  }
  readonly theme: ReaderTheme
  readonly anchor: string | null
  readonly entry: {
    readonly href: string
    readonly file: string
    readonly heading_ids: readonly string[]
    readonly relative_path: string
  }
  readonly view: {
    readonly version: string | null
    readonly binary_sha256: string
    readonly source_sha: string | null
  }
  readonly cli: {
    readonly version: string | null
    readonly binary_sha256: string
  }
  readonly manifest_sha256: string
  readonly files: readonly ReaderPackageFile[]
  readonly assets: readonly ReaderPackageFile[]
}

/** Reader package returned to the workbench. */
export interface ReaderPackage {
  readonly id: string
  readonly source: ReaderPackageMeta['source']
  readonly theme: ReaderTheme
  readonly anchor: string | null
  readonly entry_href: string
  readonly heading_ids: readonly string[]
  readonly view: ReaderPackageMeta['view']
  readonly cli: ReaderPackageMeta['cli']
  readonly manifest_sha256: string
  readonly created_at: string
  readonly cached: boolean
  readonly package_url: string
}

/** Expected identities one manifest must match. */
export interface ViewManifestExpectation {
  readonly sourceSha256: string
  readonly viewBinarySha256: string
  readonly cliBinarySha256: string
  readonly theme: ReaderTheme
  readonly anchor: string | null
  readonly relativePath: string
}

/** Parsed View manifest values the bridge consumes. */
export interface ViewManifest {
  readonly schemaVersion: number
  readonly mode: string
  readonly theme: ReaderTheme
  readonly executed: boolean
  readonly requires: Record<string, unknown>
  readonly producers: Record<string, unknown>
  readonly entry: {
    readonly href: string
    readonly file: string
    readonly heading_ids: readonly string[]
    readonly relative_path: string
    readonly anchor: string | null
    readonly sha256: string
  }
  readonly pages: readonly {
    readonly source_sha256: string
    readonly source_status: string
    readonly relative_path: string
    readonly sha256: string
  }[]
  readonly files: readonly ReaderPackageFile[]
  readonly assets: readonly ReaderPackageFile[]
}

/** Read a plain object or throw a manifest error. */
function objectOf(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ReaderError(READER_ERROR.manifestInvalid, `${label} must be an object`)
  }
  return value as Record<string, unknown>
}

/** Read a required string. */
function stringOf(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value === '') throw new ReaderError(READER_ERROR.manifestInvalid, `${label}.${key} must be a non-empty string`)
  return value
}

/** Read an optional string. */
function optionalString(record: Record<string, unknown>, key: string, label: string): string | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new ReaderError(READER_ERROR.manifestInvalid, `${label}.${key} must be a string`)
  return value
}

/** Read a required digest as bare lowercase hex. */
function digestOf(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key]
  if (typeof value !== 'string') throw new ReaderError(READER_ERROR.manifestInvalid, `${label}.${key} must be a digest`)
  const match = /^(?:sha256:)?([0-9a-f]{64})$/.exec(value)
  if (match?.[1] === undefined) throw new ReaderError(READER_ERROR.manifestInvalid, `${label}.${key} must be a SHA-256 digest`)
  return match[1]
}

/** Read one file list with path and digest. */
function fileList(record: Record<string, unknown>, key: string, label: string): ReaderPackageFile[] {
  const value = record[key]
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new ReaderError(READER_ERROR.manifestInvalid, `${label}.${key} must be an array`)
  return value.map((item, index) => {
    const file = objectOf(item, `${label}.${key}[${index}]`)
    const path = stringOf(file, 'path', `${label}.${key}[${index}]`)
    assertPackagePath(path, `${label}.${key}[${index}].path`)
    return {
      path,
      sha256: digestOf(file, 'sha256', `${label}.${key}[${index}]`),
    }
  })
}

/** Reject a package-relative path that could escape or execute. */
export function assertPackagePath(path: string, label: string): void {
  if (path === '' || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\') || path.includes('\0')) {
    throw new ReaderError(READER_ERROR.manifestInvalid, `${label} is not a package-relative path: ${path}`)
  }
  const segments = path.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new ReaderError(READER_ERROR.manifestInvalid, `${label} is not a safe package path: ${path}`)
  }
  if (/\.(?:m?js|jsx|ts|tsx)$/i.test(path)) {
    throw new ReaderError(READER_ERROR.manifestInvalid, `${label} must not contain scripts: ${path}`)
  }
}

/** Parse one `marqdo.view-export` manifest. */
export function parseViewManifest(value: unknown): ViewManifest {
  const record = objectOf(value, 'manifest')
  const schemaVersion = record.schema_version
  if (record.schema !== 'marqdo.view-export' || schemaVersion !== 1) {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'unsupported View export schema')
  }
  const theme = stringOf(record, 'theme', 'manifest')
  if (theme !== 'light' && theme !== 'dark') throw new ReaderError(READER_ERROR.manifestInvalid, `unknown View theme: ${theme}`)
  const entry = objectOf(record.entry, 'manifest.entry')
  const rawPages = record.pages
  if (!Array.isArray(rawPages) || rawPages.length !== 1) {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'embedded export must contain exactly one page')
  }
  const page = objectOf(rawPages[0], 'manifest.pages[0]')
  const rawHeadingIds = entry.heading_ids
  if (!Array.isArray(rawHeadingIds) || !rawHeadingIds.every(item => typeof item === 'string')) {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'manifest.entry.heading_ids must be a string array')
  }
  return {
    schemaVersion,
    mode: stringOf(record, 'mode', 'manifest'),
    theme,
    executed: record.executed === true,
    requires: objectOf(record.requires, 'manifest.requires'),
    producers: objectOf(record.producers, 'manifest.producers'),
    entry: {
      href: stringOf(entry, 'href', 'manifest.entry'),
      file: stringOf(entry, 'file', 'manifest.entry'),
      heading_ids: rawHeadingIds,
      relative_path: stringOf(entry, 'relative_path', 'manifest.entry'),
      anchor: optionalString(entry, 'anchor', 'manifest.entry'),
      sha256: digestOf(entry, 'sha256', 'manifest.entry'),
    },
    pages: [{
      source_sha256: digestOf(page, 'source_sha256', 'manifest.pages[0]'),
      source_status: stringOf(page, 'source_status', 'manifest.pages[0]'),
      relative_path: stringOf(page, 'relative_path', 'manifest.pages[0]'),
      sha256: digestOf(page, 'sha256', 'manifest.pages[0]'),
    }],
    files: fileList(record, 'files', 'manifest'),
    assets: fileList(record, 'assets', 'manifest'),
  }
}

/** Validate the manifest against the exact source, Tool and CLI identities. */
export function validateViewManifest(manifest: ViewManifest, expected: ViewManifestExpectation): void {
  if (manifest.mode !== 'embedded') throw new ReaderError(READER_ERROR.manifestInvalid, `View export mode is ${manifest.mode}, expected embedded`)
  if (manifest.executed) throw new ReaderError(READER_ERROR.manifestInvalid, 'View embed manifest claims execution')
  if (manifest.theme !== expected.theme) throw new ReaderError(READER_ERROR.manifestInvalid, 'View theme does not match the request')
  if (manifest.requires.markdown_profile !== 'marqdo.md.v1') {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'View export markdown profile is not marqdo.md.v1')
  }
  const protocols = manifest.requires.protocols
  if (!Array.isArray(protocols)
    || !protocols.includes('marqdo.analysis')
    || !protocols.includes('marqdo.observation')
    || !protocols.includes('marqdo.cli-tool')) {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'View export does not declare the current marqdo.analysis / marqdo.observation / marqdo.cli-tool contracts')
  }
  const viewProducer = objectOf(manifest.producers.view, 'manifest.producers.view')
  if (digestOf(viewProducer, 'binary_sha256', 'manifest.producers.view') !== expected.viewBinarySha256) {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'View producer digest does not match the installed Tool')
  }
  const cliProducer = manifest.producers.cli
  if (cliProducer !== null && cliProducer !== undefined) {
    const cli = objectOf(cliProducer, 'manifest.producers.cli')
    if (digestOf(cli, 'binary_sha256', 'manifest.producers.cli') !== expected.cliBinarySha256) {
      throw new ReaderError(READER_ERROR.manifestInvalid, 'CLI producer digest does not match the active Runtime')
    }
  }
  const page = manifest.pages[0]
  if (page === undefined) throw new ReaderError(READER_ERROR.manifestInvalid, 'View export has no page')
  if (page.source_sha256 !== expected.sourceSha256) {
    throw new ReaderError(READER_ERROR.sourceChanged, 'View export source digest does not match the selected document')
  }
  if (page.source_status !== 'static-ok' && page.source_status !== 'markdown-only') {
    throw new ReaderError(READER_ERROR.manifestInvalid, `unexpected View source status: ${page.source_status}`)
  }
  if (manifest.entry.relative_path !== expected.relativePath || page.relative_path !== expected.relativePath) {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'View export entry path does not match the request')
  }
  assertPackagePath(manifest.entry.file, 'manifest.entry.file')
  assertPackagePath(manifest.entry.href.split('#')[0] ?? '', 'manifest.entry.href')
  if (manifest.entry.anchor !== expected.anchor) {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'View export anchor does not match the request')
  }
  if (expected.anchor !== null && !manifest.entry.heading_ids.includes(expected.anchor)) {
    throw new ReaderError(READER_ERROR.anchorMissing, `requested anchor does not exist: ${expected.anchor}`)
  }
  if (expected.anchor === null && manifest.entry.href !== manifest.entry.file) {
    throw new ReaderError(READER_ERROR.manifestInvalid, 'View export has an unexpected entry fragment')
  }
}

/**
 * Verify every package file digest and ensure the entry file is listed.
 * @param packageRoot - extracted package directory.
 * @param manifest - validated manifest.
 * @returns the verified file list.
 */
export async function verifyPackageFiles(packageRoot: string, manifest: ViewManifest): Promise<ReaderPackageFile[]> {
  const all = [...manifest.files, ...manifest.assets]
  const seen = new Set<string>()
  let total = 0
  for (const file of all) {
    assertPackagePath(file.path, 'package file')
    if (seen.has(file.path)) throw new ReaderError(READER_ERROR.manifestInvalid, `duplicate package file: ${file.path}`)
    seen.add(file.path)
    const target = join(packageRoot, file.path)
    if (!isWithin(packageRoot, target)) throw new ReaderError(READER_ERROR.packageInvalid, `package file escapes its root: ${file.path}`)
    const info = await lstat(target).catch(() => undefined)
    if (info === undefined || !info.isFile() || info.isSymbolicLink()) {
      throw new ReaderError(READER_ERROR.packageInvalid, `package file is not a regular file: ${file.path}`)
    }
    if (info.size > 16 * 1024 * 1024) throw new ReaderError(READER_ERROR.packageInvalid, `package file exceeds its size limit: ${file.path}`)
    total += info.size
    if (total > 64 * 1024 * 1024) throw new ReaderError(READER_ERROR.packageInvalid, 'package exceeds its total size limit')
    const actual = await digestFile(target)
    if (actual !== `sha256:${file.sha256}`) throw new ReaderError(READER_ERROR.packageInvalid, `package file digest mismatch: ${file.path}`)
  }
  if (!seen.has(manifest.entry.file)) throw new ReaderError(READER_ERROR.manifestInvalid, 'entry file is not listed in the package')
  return all
}
