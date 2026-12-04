/**
 * Read-only projection of one workspace's Marqdo dependency identity.
 *
 * The application does not parse `marqdo.yaml`/`marqdo.lock` and never builds a
 * second dependency graph. It records whether the files exist, their digests and
 * sizes; semantic validation is performed only on explicit user action through
 * the CLI's public `sync --locked --json` command.
 *
 * @module @marqdo/mqdh-harness/ecosystem/project
 */

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { digestFile } from '../core/fsx.ts'

/** One project file's local identity. */
export interface ProjectFileIdentity {
  readonly present: boolean
  readonly name: string
  readonly digest: string | null
  readonly size: number | null
}

/** Read-only project dependency status. */
export interface ProjectDependencyStatus {
  readonly workspace: string
  readonly manifest: ProjectFileIdentity
  readonly lock: ProjectFileIdentity
  /** `absent` when neither file exists; `unverified` when a file exists but no explicit check ran. */
  readonly status: 'absent' | 'unverified'
}

/** Read one project file identity without following a symlink outside the workspace. */
async function readFileIdentity(workspace: string, name: string): Promise<ProjectFileIdentity> {
  const path = join(workspace, name)
  const info = await stat(path).catch(() => undefined)
  if (info === undefined || !info.isFile()) return { present: false, name, digest: null, size: null }
  return { present: true, name, digest: await digestFile(path), size: info.size }
}

/**
 * Project the declared/locked dependency files for one workspace.
 * This performs no write and no CLI invocation.
 * @param workspace - absolute workspace path.
 */
export async function readProjectDependencies(workspace: string): Promise<ProjectDependencyStatus> {
  const [manifest, lock] = await Promise.all([
    readFileIdentity(workspace, 'marqdo.yaml'),
    readFileIdentity(workspace, 'marqdo.lock'),
  ])
  return {
    workspace,
    manifest,
    lock,
    status: manifest.present || lock.present ? 'unverified' : 'absent',
  }
}

/** Public `std:` import paths for the modules of one verified Bundle. */
export function stdImportPaths(modules: readonly string[]): string[] {
  return modules.map(module => `std:${module.replace(/\.mq\.md$/, '')}`)
}

/** Group public import paths by their first namespace segment. */
export function stdImportGroups(modules: readonly string[]): { namespace: string; imports: string[] }[] {
  const groups = new Map<string, string[]>()
  for (const module of modules) {
    const relative = module.replace(/\.mq\.md$/, '')
    const slash = relative.indexOf('/')
    const namespace = slash === -1 ? relative : relative.slice(0, slash)
    groups.set(namespace, [...(groups.get(namespace) ?? []), `std:${relative}`])
  }
  return [...groups.entries()]
    .sort((left, right) => left[0].localeCompare(right[0], 'en'))
    .map(([namespace, imports]) => ({ namespace, imports: imports.sort() }))
}
