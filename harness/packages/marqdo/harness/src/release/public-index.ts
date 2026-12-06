/**
 * Public release index consumer (`current.json` + immutable snapshot).
 *
 * One shared client is consumed by both ecosystem discovery (`CLI`/`Std`/`Tool`)
 * and application self-update (`app-harness`). It fetches `<origin>/data/current.json`,
 * verifies schema, timeliness, immutable snapshot path binding (`/data/snapshots/<sha256>.json`),
 * and exact SHA-256 digest of the snapshot bytes before returning any release record.
 * All transport goes through the shared {@link EgressClient}.
 *
 * @module @marqdo/mqdh-harness/release/public-index
 */

import { createHash } from 'node:crypto'
import type { EgressClient } from '../network/client.ts'
import { NetworkError } from '../network/client.ts'

/** Official public release index origin published by the root repository. */
export const PUBLIC_INDEX_ORIGIN = 'https://marqdo.com'

/** Official public release index pointer URL. */
export const PUBLIC_INDEX_POINTER = `${PUBLIC_INDEX_ORIGIN}/data/current.json`

/** Default maximum accepted age of a public snapshot (90 days). */
export const DEFAULT_INDEX_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000

/** Maximum tolerated future clock skew on index timestamps (10 minutes). */
export const DEFAULT_MAX_FUTURE_SKEW_MS = 10 * 60 * 1000

/** Validated `current.json` pointer document. */
export interface PublicIndexPointer {
  readonly schema_version: 1
  readonly revision: number | null
  readonly sha256: string
  readonly snapshot: string
  readonly verified_at: string | null
}

/** One asset inside a public snapshot release record. */
export interface SnapshotAsset {
  readonly asset_id?: string | undefined
  readonly name: string
  readonly size: number
  readonly sha256: string
  readonly target: string
  readonly kind: string
  readonly download_url: string
  readonly platform_status: string
  readonly signature_state?: string | undefined
}

/** One release inside a public snapshot. */
export interface SnapshotRelease {
  readonly release_id?: string | undefined
  readonly component_id: string
  readonly version: string
  readonly tag: string
  readonly channel: string
  readonly source_sha: string
  readonly release_url: string
  readonly distribution_state: string
  readonly published_at?: string | undefined
  readonly assets: readonly SnapshotAsset[]
}

/** Validated immutable snapshot payload. */
export interface PublicReleaseSnapshot {
  readonly schema_version: 1
  readonly generated_at: string
  readonly snapshot_revision: number | null
  readonly releases: readonly SnapshotRelease[]
  readonly withdrawals: readonly string[]
}

/** Error raised when the public release index cannot be fetched or fails validation. */
export class PublicIndexError extends Error {
  override name = 'PublicIndexError'
  readonly code: string
  readonly status: number | null

  constructor(code: string, message: string, status: number | null = null) {
    super(message)
    this.code = code
    this.status = status
  }
}

/** Options for {@link fetchPublicSnapshot}. */
export interface FetchPublicIndexOptions {
  readonly purpose: 'release' | 'update'
  /** Index origin; defaults to {@link PUBLIC_INDEX_ORIGIN}. */
  readonly origin?: string | undefined
  /** Maximum accepted snapshot age in milliseconds. */
  readonly maxAgeMs?: number | undefined
  /** Maximum future clock skew in milliseconds. */
  readonly maxFutureSkewMs?: number | undefined
  /** Clock override for deterministic tests. */
  readonly now?: (() => number) | undefined
}

/** Validate one ISO timestamp against future skew and optional max age. */
function validateTimestamp(
  value: string,
  label: string,
  nowMs: number,
  maxAgeMs: number,
  maxFutureSkewMs: number,
): void {
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) {
    throw new PublicIndexError('invalid_timestamp', `${label} is not a valid ISO timestamp: ${value}`)
  }
  if (parsed - nowMs > maxFutureSkewMs) {
    throw new PublicIndexError('future_index', `${label} is too far in the future: ${value}`)
  }
  if (nowMs - parsed > maxAgeMs) {
    throw new PublicIndexError('expired_index', `${label} is older than the allowed freshness window: ${value}`)
  }
}

/** Extract withdrawn release identifiers from the optional `withdrawals` array. */
function parseWithdrawals(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const ids: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim() !== '') {
      ids.push(item.trim())
    } else if (typeof item === 'object' && item !== null) {
      const record = item as Record<string, unknown>
      for (const field of ['release_id', 'tag', 'id']) {
        const value = record[field]
        if (typeof value === 'string' && value.trim() !== '') ids.push(value.trim())
      }
      if (typeof record.component_id === 'string' && typeof record.version === 'string') {
        ids.push(`${record.component_id}@${record.version}`)
      }
    }
  }
  return ids
}

/** Whether a snapshot release is excluded by the snapshot's withdrawal list. */
export function isReleaseWithdrawn(release: SnapshotRelease, withdrawals: readonly string[]): boolean {
  if (withdrawals.length === 0) return false
  const set = new Set(withdrawals)
  return (release.release_id !== undefined && set.has(release.release_id))
    || set.has(release.tag)
    || set.has(`${release.component_id}@${release.version}`)
    || set.has(`${release.component_id}-${release.version}`)
}

/**
 * Fetch and verify `current.json` and its immutable SHA-256-addressed snapshot.
 * @param network - shared egress client.
 * @param options - purpose, origin and freshness bounds.
 * @returns verified pointer and snapshot payload.
 */
export async function fetchPublicSnapshot(
  network: EgressClient,
  options: FetchPublicIndexOptions,
): Promise<{ readonly pointer: PublicIndexPointer; readonly snapshot: PublicReleaseSnapshot }> {
  const origin = (options.origin ?? PUBLIC_INDEX_ORIGIN).replace(/\/$/, '')
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_INDEX_MAX_AGE_MS
  const maxFutureSkewMs = options.maxFutureSkewMs ?? DEFAULT_MAX_FUTURE_SKEW_MS
  const nowMs = (options.now ?? (() => Date.now()))()

  let pointerResp
  try {
    pointerResp = await network.request({
      purpose: options.purpose,
      url: `${origin}/data/current.json`,
      method: 'GET',
      maxBytes: 256 * 1024,
      timeoutMs: 30_000,
    })
  } catch (error) {
    if (error instanceof NetworkError) throw new PublicIndexError(error.code, error.message, error.status)
    throw error
  }
  if (pointerResp.status < 200 || pointerResp.status >= 300) {
    throw new PublicIndexError(`http_${pointerResp.status}`, `public release pointer fetch failed with HTTP ${pointerResp.status}`, pointerResp.status)
  }
  let rawPointer: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(pointerResp.body.toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object')
    rawPointer = parsed as Record<string, unknown>
  } catch {
    throw new PublicIndexError('invalid_response', 'public release pointer is not valid JSON')
  }
  const sha256 = typeof rawPointer.sha256 === 'string' ? rawPointer.sha256.toLowerCase() : ''
  const snapshotPath = typeof rawPointer.snapshot === 'string' ? rawPointer.snapshot : ''
  if (rawPointer.schema_version !== 1 || !/^[0-9a-f]{64}$/.test(sha256) || snapshotPath !== `/data/snapshots/${sha256}.json`) {
    throw new PublicIndexError('invalid_response', 'public release pointer failed schema validation')
  }
  const verifiedAt = typeof rawPointer.verified_at === 'string' && rawPointer.verified_at.trim() !== ''
    ? rawPointer.verified_at.trim()
    : null
  if (verifiedAt !== null) {
    validateTimestamp(verifiedAt, 'current.json verified_at', nowMs, maxAgeMs, maxFutureSkewMs)
  }
  const pointer: PublicIndexPointer = {
    schema_version: 1,
    revision: typeof rawPointer.revision === 'number' && Number.isInteger(rawPointer.revision) ? rawPointer.revision : null,
    sha256,
    snapshot: snapshotPath,
    verified_at: verifiedAt,
  }

  let snapResp
  try {
    snapResp = await network.request({
      purpose: options.purpose,
      url: `${origin}${snapshotPath}`,
      method: 'GET',
      maxBytes: 8 * 1024 * 1024,
      timeoutMs: 30_000,
    })
  } catch (error) {
    if (error instanceof NetworkError) throw new PublicIndexError(error.code, error.message, error.status)
    throw error
  }
  if (snapResp.status < 200 || snapResp.status >= 300) {
    throw new PublicIndexError(`http_${snapResp.status}`, `public snapshot fetch failed with HTTP ${snapResp.status}`, snapResp.status)
  }
  const actualSha = createHash('sha256').update(snapResp.body).digest('hex')
  if (actualSha !== sha256) {
    throw new PublicIndexError('digest_mismatch', `public snapshot SHA-256 mismatch: expected ${sha256}, got ${actualSha}`)
  }
  let rawSnap: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(snapResp.body.toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object')
    rawSnap = parsed as Record<string, unknown>
  } catch {
    throw new PublicIndexError('invalid_response', 'public snapshot is not valid JSON')
  }
  if (rawSnap.schema_version !== undefined && rawSnap.schema_version !== 1) {
    throw new PublicIndexError('invalid_response', `unsupported public snapshot schema_version: ${String(rawSnap.schema_version)}`)
  }
  if (!Array.isArray(rawSnap.releases)) {
    throw new PublicIndexError('invalid_response', 'public snapshot has no releases array')
  }
  const generatedAt = typeof rawSnap.generated_at === 'string' ? rawSnap.generated_at.trim() : ''
  if (generatedAt !== '') {
    validateTimestamp(generatedAt, 'snapshot generated_at', nowMs, maxAgeMs, maxFutureSkewMs)
  }
  const snapshot: PublicReleaseSnapshot = {
    schema_version: 1,
    generated_at: generatedAt,
    snapshot_revision: typeof rawSnap.snapshot_revision === 'number' && Number.isInteger(rawSnap.snapshot_revision)
      ? rawSnap.snapshot_revision
      : pointer.revision,
    releases: rawSnap.releases as SnapshotRelease[],
    withdrawals: parseWithdrawals(rawSnap.withdrawals),
  }
  return { pointer, snapshot }
}
