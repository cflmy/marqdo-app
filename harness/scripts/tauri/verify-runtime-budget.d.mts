export declare const DEFAULT_MAX_BYTES: number
export interface RuntimeArchiveBudgetReport {
  readonly schema: string
  readonly schema_version: number
  readonly status: 'PASS' | 'FAIL'
  readonly maxBytes: number
  readonly maxMiB: number
  readonly totalBytes: number
  readonly totalMiB: number
  readonly overBudget: boolean
  readonly archives: ReadonlyArray<{
    readonly name: string
    readonly bytes: number
    readonly mib: number
    readonly entryCount: number
  }>
  readonly violations: ReadonlyArray<{
    readonly archive: string
    readonly matches: ReadonlyArray<{ readonly rule: string; readonly entry: string }>
  }>
}
export declare function verifyRuntimeArchives(
  archivePaths: readonly string[],
  maxBytes?: number,
): RuntimeArchiveBudgetReport
