/**
 * Single source of the product version.
 *
 * The version lives in this package's `package.json`; the release pipeline reads
 * the same file, so the launcher, the release manifest and the update check can
 * never disagree about "current".
 *
 * @module @marqdo/mqdh-harness/version
 */

import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const manifest = require('../package.json') as { name?: unknown; version?: unknown }

/** Product package name (not the DSH fork name). */
export const APP_NAME = 'marqdo-harness'

/** Installed command name. */
export const APP_COMMAND = 'mqdh'

/** Product version, read from the package manifest. */
export const APP_VERSION = typeof manifest.version === 'string' ? manifest.version : '0.0.0'
