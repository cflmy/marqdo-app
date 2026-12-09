/**
 * The active application + Node combination installed under `MQDH_INSTALL_ROOT`.
 *
 * The desktop host, the updater and `doctor` must agree on which immutable
 * application tree and which Node runtime layer are active. This module owns
 * that pointer and resolves it to concrete paths. The pointer is not a trust
 * source by itself: every resolved path stays inside the install root, the
 * application tree must expose the launcher, and the Node layer must exist.
 *
 * @module @marqdo/mqdh-harness/distribution/install-state
 */

import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { assertWithin, readJson, realpathWithin } from '../core/fsx.ts'
import { isSafeVersionId } from './install-root.ts'
import type { InstallLayout } from './install-root.ts'

/** Active application pointer schema. */
export const APP_CURRENT_SCHEMA = 'marqdo.mqdh.app-current'

/** Active application pointer schema revision. */
export const APP_CURRENT_SCHEMA_VERSION = 1

/** Directory under the install root that holds immutable Node layers. */
export const NODE_LAYERS_DIR = 'node'

/** Identity of one immutable Node runtime layer. */
export interface NodeLayerIdentity {
  readonly version: string
  readonly target: string
  readonly sha256: string
  readonly install_id: string
}

/** Active application + Node pointer. */
export interface AppCurrentPointer {
  readonly schema: typeof APP_CURRENT_SCHEMA
  readonly schema_version: typeof APP_CURRENT_SCHEMA_VERSION
  readonly version: string
  readonly install_id: string
  readonly source_sha: string
  /** Verified Node layer, or null for a legacy pointer created before layering. */
  readonly node: NodeLayerIdentity | null
  /** Digest of the plan the user authorized, or null for a direct installation. */
  readonly plan_id: string | null
  readonly previous: string | null
  readonly previous_version: string | null
  readonly previous_node: NodeLayerIdentity | null
  readonly updated_at: string
}

/** One validated active combination. */
export interface ActiveCombination {
  readonly pointer: AppCurrentPointer
  readonly appTree: string
  /** Absolute Node binary, or null when the host provides its own verified Node. */
  readonly nodeBinary: string | null
}

/** A rejected pointer or layer, with a stable code and actionable detail. */
export interface InstallStateIssue {
  readonly code: string
  readonly message: string
}

/** Read the immutable Node layer id for one verified Node identity. */
export function nodeLayerId(identity: Pick<NodeLayerIdentity, 'version' | 'target' | 'sha256'>): string {
  if (!/^[0-9]+(?:\.[0-9]+){1,2}(?:-[0-9A-Za-z.-]+)?$/.test(identity.version)) {
    throw new Error(`invalid Node version: ${identity.version}`)
  }
  if (!/^[a-z0-9_]+(?:-[a-z0-9_]+)+$/.test(identity.target)) {
    throw new Error(`invalid target triple: ${identity.target}`)
  }
  if (!/^[0-9a-f]{64}$/.test(identity.sha256)) {
    throw new Error(`invalid Node layer SHA-256: ${identity.sha256}`)
  }
  const id = `node-${identity.version}-${identity.target}-${identity.sha256.slice(0, 12)}`
  if (!isSafeVersionId(id)) throw new Error(`unsafe Node layer id: ${id}`)
  return id
}

/** Build one Node layer identity from a verified artifact. */
export function nodeLayerIdentity(input: {
  readonly version: string
  readonly target: string
  readonly sha256: string
}): NodeLayerIdentity {
  const sha256 = input.sha256.trim().toLowerCase()
  return {
    version: input.version.trim().replace(/^v/, ''),
    target: input.target.trim(),
    sha256,
    install_id: nodeLayerId({ ...input, sha256 }),
  }
}

/** Path to one immutable Node layer directory. */
export function nodeLayerPath(layout: InstallLayout, identity: NodeLayerIdentity): string {
  const path = join(layout.node, identity.install_id)
  assertWithin(layout.node, path, 'Node layer')
  return path
}

/** Path to the Node binary inside one layer, accepting a nested `runtime/` layout. */
export function nodeBinaryPath(layer: string): string {
  return process.platform === 'win32' ? join(layer, 'node.exe') : join(layer, 'node')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nullableString(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} must be a string when present`)
  return value
}

/** Validate one Node layer identity. */
function parseNodeIdentity(value: unknown): NodeLayerIdentity | null {
  if (value === undefined || value === null) return null
  if (!isRecord(value)) throw new Error('node must be an object when present')
  const version = value.version
  const target = value.target
  const sha256 = value.sha256
  const installId = value.install_id
  if (typeof version !== 'string' || typeof target !== 'string' || typeof sha256 !== 'string' || typeof installId !== 'string') {
    throw new Error('node requires string version, target, sha256 and install_id')
  }
  const identity = nodeLayerIdentity({ version, target, sha256 })
  if (installId !== identity.install_id) throw new Error('node.install_id does not match its identity')
  return identity
}

/** Parse and validate one pointer document. */
export function parseAppCurrentPointer(raw: unknown): AppCurrentPointer {
  if (!isRecord(raw)) throw new Error('active pointer is not an object')
  if (raw.schema !== APP_CURRENT_SCHEMA || raw.schema_version !== APP_CURRENT_SCHEMA_VERSION) {
    throw new Error('active pointer has an unsupported schema')
  }
  const version = raw.version
  const installId = raw.install_id
  const sourceSha = raw.source_sha
  const updatedAt = raw.updated_at
  if (typeof version !== 'string' || version.trim() === '') throw new Error('active pointer has no version')
  if (typeof installId !== 'string' || !isSafeVersionId(installId)) throw new Error('active pointer has an unsafe install_id')
  if (typeof sourceSha !== 'string' || !/^[0-9a-f]{40}$/.test(sourceSha)) throw new Error('active pointer has no source SHA')
  if (typeof updatedAt !== 'string' || Number.isNaN(Date.parse(updatedAt))) throw new Error('active pointer has no valid updated_at')
  return {
    schema: APP_CURRENT_SCHEMA,
    schema_version: APP_CURRENT_SCHEMA_VERSION,
    version,
    install_id: installId,
    source_sha: sourceSha,
    node: parseNodeIdentity(raw.node),
    plan_id: nullableString(raw.plan_id, 'plan_id'),
    previous: nullableString(raw.previous, 'previous'),
    previous_version: nullableString(raw.previous_version, 'previous_version'),
    previous_node: parseNodeIdentity(raw.previous_node),
    updated_at: updatedAt,
  }
}

/** Read and validate the active pointer, or null when it is absent or invalid. */
export async function readAppCurrentPointer(layout: InstallLayout): Promise<AppCurrentPointer | null> {
  const raw = await readJson<unknown>(layout.current)
  if (raw === undefined) return null
  try {
    return parseAppCurrentPointer(raw)
  } catch {
    return null
  }
}

/** One candidate combination to try, active first and previous second. */
function candidatePointers(pointer: AppCurrentPointer): AppCurrentPointer[] {
  const candidates: AppCurrentPointer[] = [pointer]
  if (pointer.previous !== null && pointer.previous_version !== null) {
    candidates.push({
      ...pointer,
      version: pointer.previous_version,
      install_id: pointer.previous,
      node: pointer.previous_node,
      previous: null,
      previous_version: null,
      previous_node: null,
    })
  }
  return candidates
}

/** Whether a file is readable. */
async function readable(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

/** Whether a file is readable and executable (readable on Windows). */
async function executable(path: string): Promise<boolean> {
  try {
    await access(path, process.platform === 'win32' ? constants.R_OK : constants.R_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve one pointer to a usable application tree and Node layer.
 * @param layout - install layout under `MQDH_INSTALL_ROOT`.
 * @param pointer - validated pointer.
 * @returns the concrete combination, or a stable issue describing the first missing layer.
 */
export async function resolveAppCombination(
  layout: InstallLayout,
  pointer: AppCurrentPointer,
): Promise<{ combination: ActiveCombination | null; issue: InstallStateIssue | null }> {
  for (const candidate of candidatePointers(pointer)) {
    const appPath = join(layout.versions, candidate.install_id)
    try {
      assertWithin(layout.versions, appPath, 'application tree')
    } catch (error) {
      return { combination: null, issue: { code: 'app.outside_install_root', message: String(error) } }
    }
    let appTree: string
    try {
      appTree = await realpathWithin(layout.versions, appPath, 'application tree')
    } catch {
      continue
    }
    const app = await stat(appTree).catch(() => null)
    if (app === null || !app.isDirectory()) {
      continue
    }
    if (!await readable(join(appTree, 'scripts', 'mqdh.mjs'))) {
      continue
    }
    let nodeBinary: string | null = null
    if (candidate.node !== null) {
      let layer: string
      try {
        layer = await realpathWithin(layout.node, nodeLayerPath(layout, candidate.node), 'Node layer')
      } catch {
        continue
      }
      const binary = nodeBinaryPath(layer)
      try {
        await realpathWithin(layer, binary, 'Node binary')
      } catch {
        continue
      }
      if (!await executable(binary)) {
        continue
      }
      nodeBinary = binary
    }
    return { combination: { pointer: candidate, appTree, nodeBinary }, issue: null }
  }
  return {
    combination: null,
    issue: {
      code: 'app.no_usable_combination',
      message: `neither the active nor the previous application tree under ${layout.versions} is usable`,
    },
  }
}
