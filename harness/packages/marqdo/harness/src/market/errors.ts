/**
 * Stable market failure codes.
 *
 * The workbench maps these codes to actionable UI states; the model never sees
 * them because market mutations are user-only. Codes are part of the local
 * application contract and may be asserted by tests.
 *
 * @module @marqdo/mqdh-harness/market/errors
 */

/** Market/configuration/capability failure with a stable code. */
export class MarketError extends Error {
  override name = 'MarketError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Canonical local error codes. */
export const MARKET_ERROR = {
  configInvalid: 'market.config_invalid',
  sourceUnknown: 'market.source_unknown',
  sourceDuplicate: 'market.source_duplicate',
  sourceInUse: 'market.source_in_use',
  entryUnknown: 'market.entry_unknown',
  entryUnavailable: 'market.entry_unavailable',
  refreshFailed: 'market.refresh_failed',
  installFailed: 'market.install_failed',
  archiveUnsafe: 'market.archive_unsafe',
  digestMismatch: 'market.digest_mismatch',
  signatureInvalid: 'market.signature_invalid',
  capabilityNotInstalled: 'extension.not_installed',
  capabilityProjectReferenced: 'extension.project_referenced',
  capabilityVersionUnknown: 'extension.version_unknown',
  capabilityToolUnavailable: 'extension.tool_unavailable',
  importUnsupported: 'extension.import_unsupported',
  importConflict: 'project.import_conflict',
  runtimeNotInstalled: 'runtime.not_installed',
  projectManifestMissing: 'project.manifest_missing',
  cliFailed: 'cli.command_failed',
  buildDeclined: 'extension.build_declined',
  buildRequired: 'extension.build_required',
  buildFailed: 'extension.build_failed',
} as const

/** One canonical market error code. */
export type MarketErrorCode = (typeof MARKET_ERROR)[keyof typeof MARKET_ERROR]
