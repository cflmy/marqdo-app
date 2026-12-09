/**
 * Installation directory layout for the application itself (not the Marqdo
 * runtime). The application lives outside `MQDH_HOME` so upgrading or
 * uninstalling it never touches private knowledge, sessions or the ecosystem.
 *
 * @module @marqdo/mqdh-harness/distribution/install-root
 */

import { homedir, platform } from 'node:os'
import { join, resolve } from 'node:path'

/** One application install tree. */
export interface InstallLayout {
  /** Installation root, e.g. `~/.local/opt/mqdh` or `%LOCALAPPDATA%\MQDH`. */
  readonly root: string
  /** Immutable application version directories. */
  readonly versions: string
  /** Immutable Node runtime layers, cached by version, target and digest. */
  readonly node: string
  /** Candidate trees that are not activated yet. */
  readonly staging: string
  /** Atomic active-version pointer. */
  readonly current: string
  /** User-visible launcher directory. */
  readonly bin: string
}

/** Default installation root for the current platform. */
export function defaultInstallRoot(): string {
  if (platform() === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim()
    return join(localAppData !== undefined && localAppData !== '' ? localAppData : join(homedir(), 'AppData', 'Local'), 'MQDH')
  }
  return join(homedir(), '.local', 'opt', 'mqdh')
}

/** Resolve the installation root from an explicit value, the environment or the default. */
export function resolveInstallRoot(configured?: string): string {
  return resolve(configured?.trim() || process.env.MQDH_INSTALL_ROOT?.trim() || defaultInstallRoot())
}

/** Derive the install layout from one root. */
export function installLayoutOf(root: string): InstallLayout {
  const base = resolve(root)
  return {
    root: base,
    versions: join(base, 'versions'),
    node: join(base, 'node'),
    staging: join(base, 'staging'),
    current: join(base, 'current.json'),
    bin: join(base, 'bin'),
  }
}

/** Whether a version directory id is safe to join. */
export function isSafeVersionId(id: string): boolean {
  return /^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(id) && !id.includes('..')
}
