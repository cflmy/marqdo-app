/**
 * Filesystem primitives shared by the Harness services.
 *
 * Every write is atomic (temp file in the destination directory, fsync, rename)
 * and every path crossing a trust boundary is checked against its root both
 * lexically and after symlink resolution.
 *
 * @module @marqdo/mqdh-harness/core/fsx
 */

import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod, copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, stat, unlink,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** Default private file mode. */
export const PRIVATE_FILE_MODE = 0o600

/** Whether `candidate` is lexically inside `root` (or equal to it). */
export function isWithin(root: string, candidate: string): boolean {
  const rootPath = resolve(root)
  const target = resolve(candidate)
  const rel = relative(rootPath, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`))
}

/** Reject a path that escapes `root` lexically. */
export function assertWithin(root: string, candidate: string, label = 'path'): void {
  if (!isWithin(root, candidate)) {
    throw new Error(`${label} escapes ${resolve(root)}: ${candidate}`)
  }
}

/**
 * Resolve an existing path and prove its real location stays inside `root`.
 * Missing targets are rejected: callers must create them first.
 */
export async function realpathWithin(root: string, candidate: string, label = 'path'): Promise<string> {
  const canonicalRoot = await realpath(resolve(root))
  const canonical = await realpath(resolve(candidate))
  if (!isWithin(canonicalRoot, canonical)) {
    throw new Error(`${label} escapes its root: ${candidate} -> ${canonical}`)
  }
  return canonical
}

/** Read a UTF-8 text file, or `undefined` when it is absent. */
export async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Read parsed JSON, or `undefined` when the file is absent. */
export async function readJson<T>(path: string): Promise<T | undefined> {
  const text = await readText(path)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`invalid JSON file: ${path}`)
  }
}

/** Atomically replace a private file. */
export async function writeFileAtomic(path: string, data: string | Uint8Array, mode = PRIVATE_FILE_MODE): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = join(dirname(path), `.${randomBytes(8).toString('hex')}.tmp`)
  const handle = await open(temporary, 'wx', mode)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temporary, path)
    await chmod(path, mode)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

/** Atomically replace a JSON file with stable formatting. */
export async function writeJsonAtomic(path: string, value: unknown, mode = PRIVATE_FILE_MODE): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, mode)
}

/** Digest of bytes as `sha256:<hex>`. */
export function digestBytes(bytes: Uint8Array | string): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

/** Digest of an existing file as `sha256:<hex>`. */
export async function digestFile(path: string): Promise<string> {
  const handle = await open(path, 'r')
  const hash = createHash('sha256')
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk)
  } finally {
    await handle.close()
  }
  return `sha256:${hash.digest('hex')}`
}

/** One file in a recursive listing. */
export interface ListedFile {
  /** Path relative to the listing root, POSIX separators. */
  readonly relative: string
  /** File size in bytes. */
  readonly size: number
}

/**
 * List regular files below a root without following symbolic links.
 *
 * Symbolic links, devices, sockets and FIFOs are rejected with the offending
 * path; a caller importing untrusted knowledge must not silently skip them.
 */
export async function listRegularFiles(root: string, limits: { maxFiles: number; maxDepth?: number }): Promise<ListedFile[]> {
  const files: ListedFile[] = []
  const maxDepth = limits.maxDepth ?? 16
  const walk = async (directory: string, depth: number, prefix: string): Promise<void> => {
    if (depth > maxDepth) throw new Error(`directory nesting exceeds ${maxDepth}: ${directory}`)
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))
    for (const entry of entries) {
      const absolute = join(directory, entry.name)
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) throw new Error(`symbolic link is not allowed: ${absolute}`)
      if (entry.isDirectory()) {
        await walk(absolute, depth + 1, relativePath)
        continue
      }
      if (!entry.isFile()) throw new Error(`special file is not allowed: ${absolute}`)
      const info = await stat(absolute)
      files.push({ relative: relativePath, size: info.size })
      if (files.length > limits.maxFiles) {
        throw new Error(`file count exceeds ${limits.maxFiles}`)
      }
    }
  }
  await walk(resolve(root), 0, '')
  return files
}

/** Recursively copy a regular-file tree with private modes, refusing links. */
export async function copyTree(root: string, destination: string, limits: { maxFiles: number }): Promise<ListedFile[]> {
  const files = await listRegularFiles(root, limits)
  for (const file of files) {
    const source = join(root, file.relative)
    const target = join(destination, file.relative)
    assertWithin(destination, target)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await copyFile(source, target, constants.COPYFILE_EXCL)
    await chmod(target, PRIVATE_FILE_MODE)
  }
  return files
}

/** Remove a file if it exists. */
export async function removeIfExists(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** Write a tiny text file used as a directory marker. */
export async function touchMarker(path: string, text: string): Promise<void> {
  await writeFileAtomic(path, text)
}

/** Whether a path exists as a regular file. */
export async function isFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile()
  } catch {
    return false
  }
}

/** Whether a path exists as a directory. */
export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory()
  } catch {
    return false
  }
}
