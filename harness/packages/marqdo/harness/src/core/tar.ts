/**
 * Safe archive extraction for trusted-source candidates.
 *
 * Only regular files and directories are extracted. Symbolic links, hard
 * links, devices, FIFOs and PAX-overridden link targets are rejected before any
 * bytes are written; paths must stay relative, NFC and unique after case
 * folding. This is deliberately a small archive reader rather than a shell-out
 * to `tar`, so the policy is testable and cannot be bypassed by archive flags.
 *
 * @module @marqdo/mqdh-harness/core/tar
 */

import { gunzipSync, inflateRawSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { assertWithin } from './fsx.ts'

/** Extraction limits enforced before writing. */
export interface ArchiveLimits {
  /** Maximum entries (files + directories). */
  readonly maxEntries: number
  /** Maximum bytes across all regular files. */
  readonly maxTotalBytes: number
  /** Maximum bytes in one regular file. */
  readonly maxFileBytes: number
  /** Maximum path length in bytes. */
  readonly maxPathBytes: number
  /** Maximum decompressed tar size. */
  readonly maxTarBytes: number
}

/** Defaults for Marqdo release archives. */
export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 20_000,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxFileBytes: 1024 * 1024 * 1024,
  maxPathBytes: 1024,
  maxTarBytes: 3 * 1024 * 1024 * 1024,
}

/** One regular file written from the archive. */
export interface ExtractedFile {
  readonly path: string
  readonly size: number
}

interface Entry {
  readonly path: string
  readonly size: number
  readonly body: Buffer
  readonly directory: boolean
  readonly executable: boolean
}

const BLOCK = 512

/** Parse a decimal/octal numeric field. */
function numeric(field: Buffer, label: string): number {
  const text = field.toString('utf8').replace(/\0.*$/s, '').trim()
  if (text === '') return 0
  if (((field[0] ?? 0) & 0x80) !== 0) throw new Error(`tar ${label}: base-256 values are not accepted`)
  if (!/^[0-7]+$/.test(text)) throw new Error(`tar ${label}: invalid octal ${JSON.stringify(text)}`)
  const value = Number.parseInt(text, 8)
  if (!Number.isSafeInteger(value)) throw new Error(`tar ${label}: value out of range`)
  return value
}

/** Verify the header checksum with the checksum field treated as spaces. */
function verifyChecksum(header: Buffer): void {
  const stored = numeric(header.subarray(148, 156), 'checksum')
  let sum = 0
  for (let index = 0; index < BLOCK; index++) {
    sum += index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0)
  }
  if (sum !== stored) throw new Error('tar header checksum mismatch')
}

/** Join a ustar prefix and name. */
function entryName(header: Buffer): string {
  const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '')
  const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '')
  return prefix ? `${prefix}/${name}` : name
}

/** Parse one PAX record sequence into key/value pairs. */
function paxRecords(body: Buffer): Map<string, string> {
  const records = new Map<string, string>()
  let offset = 0
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(body.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isInteger(length) || length <= 0 || offset + length > body.length) {
      throw new Error('tar pax: invalid record length')
    }
    const record = body.subarray(space + 1, offset + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals !== -1) records.set(record.slice(0, equals), record.slice(equals + 1))
    offset += length
  }
  return records
}

/** Normalize and validate one archive path. */
function checkPath(path: string, limits: ArchiveLimits): string {
  if (path === '' || path.includes('\0')) throw new Error('tar: empty or NUL path')
  if (Buffer.byteLength(path, 'utf8') > limits.maxPathBytes) throw new Error(`tar: path too long: ${path}`)
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) throw new Error(`tar: absolute path: ${path}`)
  const normalized = path.replace(/\/+$/, '')
  if (normalized === '') throw new Error(`tar: empty directory path: ${path}`)
  const segments = normalized.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') throw new Error(`tar: unsafe path: ${path}`)
    if (segment.includes('\\')) throw new Error(`tar: backslash in path: ${path}`)
  }
  if (normalized.normalize('NFC') !== normalized) throw new Error(`tar: non-NFC path: ${path}`)
  return normalized
}

/** Read a NUL-terminated byte string after a header. */
function readStringBody(tar: Buffer, offset: number, size: number): Buffer {
  const start = offset + BLOCK
  const end = start + size
  if (end > tar.length) throw new Error('tar: truncated entry body')
  return tar.subarray(start, end)
}

/**
 * Read all entries from an uncompressed tar buffer, enforcing the policy.
 * @param tar - complete tar bytes.
 * @param limits - extraction limits.
 */
export function readTar(tar: Buffer, limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS): Entry[] {
  const entries: Entry[] = []
  const seen = new Set<string>()
  let offset = 0
  let total = 0
  let pendingPath: string | undefined
  let pendingSize: number | undefined
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every(byte => byte === 0)) break
    verifyChecksum(header)
    const type = String.fromCharCode(header[156] || 0x30)
    const size = numeric(header.subarray(124, 136), 'size')
    const mode = numeric(header.subarray(100, 108), 'mode')
    const executable = (mode & 0o111) !== 0
    const body = readStringBody(tar, offset, size)
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK
    if (type === 'x' || type === 'g') {
      if (type === 'x') {
        const records = paxRecords(body)
        pendingPath = records.get('path') ?? pendingPath
        if (records.has('size')) pendingSize = Number.parseInt(records.get('size') ?? '', 10)
        // A PAX link override would change the entry kind; reject it outright.
        if (records.has('linkpath')) throw new Error('tar pax: link entries are not accepted')
      }
      continue
    }
    if (type === 'L') {
      pendingPath = body.toString('utf8').replace(/\0.*$/s, '')
      continue
    }
    if (type === 'K') throw new Error('tar: long link entries are not accepted')
    if (type === '1' || type === '2') throw new Error('tar: link entries are not accepted')
    if (type !== '0' && type !== '5' && type !== '\0') {
      throw new Error(`tar: unsupported entry type ${JSON.stringify(type)}`)
    }
    const rawPath = pendingPath ?? entryName(header)
    const path = checkPath(rawPath, limits)
    pendingPath = undefined
    const effectiveSize = pendingSize ?? size
    pendingSize = undefined
    if (effectiveSize !== size) throw new Error(`tar: pax size override is not accepted for ${path}`)
    if (type === '5') {
      const key = path.toLowerCase()
      if (seen.has(key)) throw new Error(`tar: duplicate path: ${path}`)
      seen.add(key)
      entries.push({ path, size: 0, body: Buffer.alloc(0), directory: true, executable: false })
      continue
    }
    const key = path.toLowerCase()
    if (seen.has(key)) throw new Error(`tar: duplicate path (case/NFC): ${path}`)
    seen.add(key)
    if (size > limits.maxFileBytes) throw new Error(`tar: file too large: ${path}`)
    total += size
    if (total > limits.maxTotalBytes) throw new Error('tar: total extracted size exceeds the limit')
    if (body.length !== size) throw new Error(`tar: truncated body for ${path}`)
    entries.push({ path, size, body, directory: false, executable })
    if (entries.length > limits.maxEntries) throw new Error('tar: entry count exceeds the limit')
  }
  if (entries.length === 0) throw new Error('tar: archive has no entries')
  if (entries.length > limits.maxEntries) throw new Error('tar: entry count exceeds the limit')
  return entries
}

/** Write validated archive entries atomically into the destination directory. */
async function writeEntries(entries: readonly Entry[], destination: string): Promise<ExtractedFile[]> {
  const written: ExtractedFile[] = []
  for (const entry of entries) {
    const target = join(destination, entry.path)
    assertWithin(destination, target)
    if (entry.directory) {
      await mkdir(target, { recursive: true, mode: 0o755 })
      continue
    }
    await mkdir(dirname(target), { recursive: true, mode: 0o755 })
    const temporary = join(dirname(target), `.${randomBytes(8).toString('hex')}.tmp`)
    const handle = await open(temporary, 'wx', 0o644)
    try {
      await handle.writeFile(entry.body)
      await handle.sync()
    } finally {
      await handle.close()
    }
    try {
      await rename(temporary, target)
      await chmod(target, entry.executable ? 0o755 : 0o644)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
    written.push({ path: entry.path, size: entry.size })
  }
  return written
}

/**
 * Decompress and safely extract a `.tar.gz` into an empty destination.
 * @param gzip - compressed archive bytes.
 * @param destination - absolute destination directory.
 * @param limits - extraction limits.
 * @returns the regular files written.
 */
export async function extractTarGz(
  gzip: Buffer,
  destination: string,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<ExtractedFile[]> {
  let tar: Buffer
  try {
    tar = gunzipSync(gzip, { maxOutputLength: limits.maxTarBytes })
  } catch (error) {
    throw new Error(`tar.gz: cannot decompress: ${error instanceof Error ? error.message : String(error)}`)
  }
  const entries = readTar(tar, limits)
  return await writeEntries(entries, destination)
}

/** Read all entries from a ZIP buffer, enforcing the same safety policy as tar. */
export function readZip(zip: Buffer, limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS): Entry[] {
  let eocd = -1
  const minOffset = Math.max(0, zip.length - 65_557)
  for (let pos = zip.length - 22; pos >= minOffset; pos--) {
    if (zip.readUInt32LE(pos) === 0x06054b50) {
      eocd = pos
      break
    }
  }
  if (eocd === -1) throw new Error('zip: end of central directory not found')
  const entryCount = zip.readUInt16LE(eocd + 10)
  const cdSize = zip.readUInt32LE(eocd + 12)
  const cdOffset = zip.readUInt32LE(eocd + 16)
  if (cdOffset + cdSize > zip.length) throw new Error('zip: central directory out of bounds')
  const entries: Entry[] = []
  const seen = new Set<string>()
  let offset = cdOffset
  let total = 0
  for (let index = 0; index < entryCount; index++) {
    if (offset + 46 > cdOffset + cdSize || zip.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('zip: invalid central directory header')
    }
    const flags = zip.readUInt16LE(offset + 8)
    const method = zip.readUInt16LE(offset + 10)
    const compressedSize = zip.readUInt32LE(offset + 20)
    const uncompressedSize = zip.readUInt32LE(offset + 24)
    const nameLen = zip.readUInt16LE(offset + 28)
    const extraLen = zip.readUInt16LE(offset + 30)
    const commentLen = zip.readUInt16LE(offset + 32)
    const externalAttr = zip.readUInt32LE(offset + 38)
    const localOffset = zip.readUInt32LE(offset + 42)
    if ((flags & 0x1) !== 0) throw new Error('zip: encrypted entries are not supported')
    const rawName = zip.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    offset += 46 + nameLen + extraLen + commentLen
    const mode = (externalAttr >>> 16) & 0o170000
    if (mode === 0o120000) throw new Error(`zip: symlink entry is not accepted: ${rawName}`)
    const directory = rawName.endsWith('/') || mode === 0o040000
    const path = checkPath(rawName, limits)
    const key = path.toLowerCase()
    if (seen.has(key)) throw new Error(`zip: duplicate path (case/NFC): ${path}`)
    seen.add(key)
    if (directory) {
      entries.push({ path, size: 0, body: Buffer.alloc(0), directory: true, executable: false })
      continue
    }
    if (uncompressedSize > limits.maxFileBytes) throw new Error(`zip: file too large: ${path}`)
    total += uncompressedSize
    if (total > limits.maxTotalBytes) throw new Error('zip: total extracted size exceeds the limit')
    if (localOffset + 30 > zip.length || zip.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`zip: invalid local header for ${path}`)
    }
    const localNameLen = zip.readUInt16LE(localOffset + 26)
    const localExtraLen = zip.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > zip.length) throw new Error(`zip: truncated data for ${path}`)
    const compressed = zip.subarray(dataStart, dataEnd)
    let body: Buffer
    if (method === 0) {
      body = Buffer.from(compressed)
    } else if (method === 8) {
      body = inflateRawSync(compressed, { maxOutputLength: limits.maxFileBytes })
    } else {
      throw new Error(`zip: unsupported compression method ${method} for ${path}`)
    }
    if (body.length !== uncompressedSize) throw new Error(`zip: size mismatch for ${path}`)
    const executable = (((externalAttr >>> 16) & 0o111) !== 0) || path.endsWith('.exe')
    entries.push({ path, size: body.length, body, directory: false, executable })
    if (entries.length > limits.maxEntries) throw new Error('zip: entry count exceeds the limit')
  }
  if (entries.length === 0) throw new Error('zip: archive has no entries')
  return entries
}

/** Safely extract a `.zip` archive into an empty destination. */
export async function extractZip(
  zip: Buffer,
  destination: string,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<ExtractedFile[]> {
  return await writeEntries(readZip(zip, limits), destination)
}

/** Extract either `.tar.gz` or `.zip` according to archive filename. */
export async function extractArchive(
  bytes: Buffer,
  filename: string,
  destination: string,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<ExtractedFile[]> {
  if (filename.toLowerCase().endsWith('.zip')) return await extractZip(bytes, destination, limits)
  return await extractTarGz(bytes, destination, limits)
}
