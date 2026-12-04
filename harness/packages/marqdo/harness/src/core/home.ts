/**
 * Marqdo Harness application home.
 *
 * One directory owns every mutable MQDH datum. The DSH session/profile/config
 * tree lives below `harness/`; Marqdo runtime artifacts, private knowledge and
 * run evidence live in sibling directories so that deleting/rebuilding an
 * artifact never touches user knowledge or sessions. Nothing outside this
 * layout is written by the Harness itself.
 *
 * @module @marqdo/mqdh-harness/core/home
 */

import { chmod, lstat, mkdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Environment variable overriding the application home. */
export const MQDH_HOME_ENV = 'MQDH_HOME'

/** Environment variable overriding the DSH home below the application home. */
export const MQDH_DSH_HOME_ENV = 'DSH_HOME'

/** Directory mode for the application home and the secret-bearing subtrees. */
export const PRIVATE_DIR_MODE = 0o700

/** Concrete paths of the application home layout. */
export interface MdhLayout {
  /** Absolute application home. */
  readonly home: string
  /** DSH session/profile/config root. */
  readonly harness: string
  /** Ecosystem root (artifacts, staging, environments, pointer). */
  readonly ecosystem: string
  /** Content-addressed verified artifacts. */
  readonly artifacts: string
  /** Candidate environments that are not activated yet. */
  readonly staging: string
  /** Activated runtime environments. */
  readonly environments: string
  /** Atomic active-environment pointer. */
  readonly current: string
  /** Rebuildable market index and change events. */
  readonly market: string
  readonly marketIndex: string
  readonly marketEvents: string
  /** Authoritative user-level installed-capability store. */
  readonly capabilities: string
  readonly capabilityIndex: string
  readonly capabilityStore: string
  readonly capabilityStaging: string
  readonly capabilityAudit: string
  /** Read-only View reader package cache. */
  readonly reader: string
  readonly readerPackages: string
  readonly readerStaging: string
  /** Private knowledge root. */
  readonly knowledge: string
  /** Imported original knowledge documents. */
  readonly knowledgeSources: string
  /** Rebuildable knowledge index projections. */
  readonly knowledgeIndex: string
  /** User-visible project workspaces. */
  readonly workspaces: string
  /** Run/update evidence. */
  readonly evidence: string
  /** Run evidence records. */
  readonly runs: string
  /** Private scratch (bounded, cleaned by the owner). */
  readonly tmp: string
  /** Product configuration. */
  readonly config: string
}

/** Resolve the application home without creating it. */
export function resolveMdhHome(configured?: string): string {
  const selected = configured?.trim()
    || process.env[MQDH_HOME_ENV]?.trim()
    || defaultMdhHome()
  return resolve(selected)
}

/** The platform-default application home: `$XDG_DATA_HOME` or `~/.local/share`. */
export function defaultMdhHome(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim()
  if (xdg) return join(xdg, 'marqdo-harness')
  return join(homedir(), '.local', 'share', 'marqdo-harness')
}

/** Derive every layout path from one absolute home. */
export function layoutOf(home: string): MdhLayout {
  const root = resolve(home)
  return {
    home: root,
    harness: join(root, 'harness'),
    ecosystem: join(root, 'ecosystem'),
    artifacts: join(root, 'ecosystem', 'artifacts'),
    staging: join(root, 'ecosystem', 'staging'),
    environments: join(root, 'ecosystem', 'environments'),
    current: join(root, 'ecosystem', 'current.json'),
    market: join(root, 'market'),
    marketIndex: join(root, 'market', 'index.json'),
    marketEvents: join(root, 'market', 'events.jsonl'),
    capabilities: join(root, 'capabilities'),
    capabilityIndex: join(root, 'capabilities', 'index.json'),
    capabilityStore: join(root, 'capabilities', 'store'),
    capabilityStaging: join(root, 'capabilities', 'staging'),
    capabilityAudit: join(root, 'capabilities', 'audit.jsonl'),
    reader: join(root, 'reader'),
    readerPackages: join(root, 'reader', 'packages'),
    readerStaging: join(root, 'reader', 'staging'),
    knowledge: join(root, 'knowledge'),
    knowledgeSources: join(root, 'knowledge', 'sources'),
    knowledgeIndex: join(root, 'knowledge', 'index'),
    workspaces: join(root, 'workspaces'),
    evidence: join(root, 'evidence'),
    runs: join(root, 'evidence', 'runs'),
    tmp: join(root, 'tmp'),
    config: join(root, 'config'),
  }
}

/**
 * Create the home layout idempotently with owner-only permissions.
 *
 * A symbolic link anywhere in the chain is refused: the home must be a real
 * directory tree owned by the user, not a redirect planted by another account.
 * @param home - absolute application home.
 * @returns the concrete layout.
 */
export async function ensureMdhHome(home: string): Promise<MdhLayout> {
  const layout = layoutOf(home)
  await mkdir(layout.home, { recursive: true, mode: PRIVATE_DIR_MODE })
  const stat = await lstat(layout.home)
  if (!stat.isDirectory()) throw new Error(`mqdh home is not a directory: ${layout.home}`)
  await chmod(layout.home, PRIVATE_DIR_MODE)
  const directories = [
    layout.harness,
    layout.ecosystem,
    layout.artifacts,
    layout.staging,
    layout.environments,
    layout.market,
    layout.capabilities,
    layout.capabilityStore,
    layout.capabilityStaging,
    layout.reader,
    layout.readerPackages,
    layout.readerStaging,
    layout.knowledge,
    layout.knowledgeSources,
    layout.knowledgeIndex,
    layout.workspaces,
    layout.evidence,
    layout.runs,
    layout.tmp,
    layout.config,
  ]
  for (const directory of directories) {
    await mkdir(directory, { recursive: true, mode: PRIVATE_DIR_MODE })
    await chmod(directory, PRIVATE_DIR_MODE)
  }
  const canonical = await realpath(layout.home)
  if (canonical !== layout.home) {
    // A parent component was a link; never silently accept it.
    throw new Error(`mqdh home resolves through a symbolic link: ${layout.home} -> ${canonical}`)
  }
  return layout
}

/** The DSH home for this application; never the user's plain `~/.dsh`. */
export function dshHomeOf(layout: MdhLayout): string {
  return layout.harness
}

/** Assert an explicitly configured DSH home is the application-owned one. */
export function assertOwnedDshHome(layout: MdhLayout, configured: string | undefined): void {
  const wanted = resolve(configured?.trim() || layout.harness)
  if (wanted !== resolve(layout.harness)) {
    throw new Error(
      `refusing to use DSH_HOME=${wanted}: Marqdo Harness owns ${layout.harness} and never writes another DSH home`,
    )
  }
}
