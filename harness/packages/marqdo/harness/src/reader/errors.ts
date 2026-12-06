/**
 * Reader bridge failure codes.
 *
 * Opening a reader package performs a static View export (a CLI `check` and
 * local HTML write) but never executes the document. Failures keep their own
 * code so the workbench can distinguish a missing Tool, a source change, an
 * invalid anchor and an untrusted package.
 *
 * @module @marqdo/mqdh-harness/reader/errors
 */

/** Reader failure with a stable local code. */
export class ReaderError extends Error {
  override name = 'ReaderError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Canonical reader failure codes. */
export const READER_ERROR = {
  viewMissing: 'reader.view_missing',
  cliMissing: 'reader.cli_missing',
  sourceInvalid: 'reader.source_invalid',
  sourceChanged: 'reader.source_changed',
  anchorMissing: 'reader.anchor_missing',
  embedUnsupported: 'reader.embed_unsupported',
  exportFailed: 'reader.export_failed',
  manifestInvalid: 'reader.manifest_invalid',
  packageMissing: 'reader.package_missing',
  packageInvalid: 'reader.package_invalid',
  knowledgeSourceMissing: 'reader.knowledge_source_missing',
} as const

/** One canonical reader failure code. */
export type ReaderErrorCode = (typeof READER_ERROR)[keyof typeof READER_ERROR]
