/**
 * Single source of the product version.
 *
 * The version lives in this package's `package.json`; the release pipeline reads
 * the same file, so the launcher, the release manifest and the update check can
 * never disagree about "current".
 *
 * @module @marqdo/mqdh-harness/version
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function loadPackageManifest(): { name?: unknown; version?: unknown } {
  for (const rel of ['../package.json', '../../package.json']) {
    const file = fileURLToPath(new URL(rel, import.meta.url))
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown; version?: unknown }
  }
  return {}
}

const manifest = loadPackageManifest()

/** Product package name (not the DSH fork name). */
export const APP_NAME = 'marqdo-harness'

/** Installed command name. */
export const APP_COMMAND = 'mqdh'

/** Product version, read from the package manifest. */
export const APP_VERSION = typeof manifest.version === 'string' ? manifest.version : '0.0.0'
