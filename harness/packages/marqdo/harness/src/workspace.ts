/**
 * Workspace document discovery and path ownership.
 *
 * A task workspace is an explicit directory, never inferred from a model
 * string. Document paths are resolved inside it and symlinks are refused, so a
 * crafted path cannot read another workspace or the Harness home.
 *
 * @module @marqdo/mqdh-harness/workspace
 */

import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { assertWithin } from './core/fsx.ts'
import type { MdhLayout } from './core/home.ts'

/** Environment override for the default workspace. */
export const MQDH_WORKSPACE_ENV = 'MQDH_WORKSPACE'

/** Resolve and create the product workspace. */
export async function ensureWorkspace(layout: MdhLayout, configured?: string): Promise<string> {
  const selected = configured?.trim() || process.env[MQDH_WORKSPACE_ENV]?.trim() || join(layout.workspaces, 'default')
  const workspace = resolve(selected)
  await mkdir(workspace, { recursive: true, mode: 0o700 })
  const canonical = await realpath(workspace)
  if (canonical !== workspace) throw new Error(`workspace resolves through a symbolic link: ${workspace}`)
  return workspace
}

/** Resolve one existing document inside the workspace, refusing links. */
export async function resolveDocument(workspace: string, relativePath: string): Promise<string> {
  if (relativePath === '' || relativePath.startsWith('/') || /^[A-Za-z]:/.test(relativePath)) {
    throw new Error(`document path must be workspace-relative: ${relativePath}`)
  }
  const absolute = resolve(workspace, relativePath)
  assertWithin(workspace, absolute, 'document')
  const stat = await lstat(absolute)
  if (stat.isSymbolicLink()) throw new Error(`document is a symbolic link: ${relativePath}`)
  if (!stat.isFile()) throw new Error(`document is not a regular file: ${relativePath}`)
  return absolute
}

/** One discoverable Marqdo document. */
export interface DocumentEntry {
  readonly relative: string
  readonly bytes: number
}

/**
 * List `.mq.md` documents below a workspace, skipping VCS/dependency trees.
 * @param workspace - absolute workspace.
 * @param limits - maximum documents and per-file bytes.
 */
export async function listDocuments(workspace: string, limits: { maxFiles?: number; maxBytes?: number } = {}): Promise<DocumentEntry[]> {
  const maxFiles = limits.maxFiles ?? 200
  const maxBytes = limits.maxBytes ?? 2 * 1024 * 1024
  const skip = new Set(['.git', 'node_modules', '.marqdo', '.mqdh', 'target', 'dist'])
  const found: DocumentEntry[] = []
  const walk = async (directory: string, prefix: string): Promise<void> => {
    if (found.length >= maxFiles) return
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))
    for (const entry of entries) {
      if (found.length >= maxFiles) return
      if (skip.has(entry.name)) continue
      const absolute = join(directory, entry.name)
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) { await walk(absolute, relativePath); continue }
      if (!entry.isFile() || !entry.name.endsWith('.mq.md')) continue
      const info = await lstat(absolute)
      if (info.size > maxBytes) continue
      found.push({ relative: relativePath, bytes: info.size })
    }
  }
  await walk(workspace, '')
  return found
}
