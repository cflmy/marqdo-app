/**
 * Bounded local network audit.
 *
 * Every MQDH-owned egress records purpose, authority, status, bytes, duration
 * and mirror use. Bodies, headers, credentials and query strings are never
 * written, so the audit can be shown in `/mqdh` and attached to a diagnostic
 * report without leaking private content.
 *
 * @module @marqdo/mqdh-harness/network/audit
 */

import { mkdir, open, readFile, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { NETWORK_PURPOSES } from './policy.ts'
import type { NetworkPurpose } from './policy.ts'

/** One audited request. */
export interface AuditEntry {
  readonly at: string
  readonly purpose: NetworkPurpose
  readonly method: string
  readonly authority: string
  readonly status: number | null
  readonly bytes: number
  readonly duration_ms: number
  readonly mirror: boolean
  readonly outcome: 'ok' | 'denied' | 'error'
  readonly code: string | null
}

/** Default audit file cap before rotation. */
export const AUDIT_MAX_BYTES = 1024 * 1024

/** Whether a parsed value has the audit fields this module writes. */
function isAuditEntry(value: unknown): value is AuditEntry {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.at === 'string'
    && typeof entry.purpose === 'string'
    && (NETWORK_PURPOSES as readonly string[]).includes(entry.purpose)
    && typeof entry.authority === 'string'
    && typeof entry.bytes === 'number'
}

/** Append-only JSONL audit with one rotated predecessor. */
export class NetworkAudit {
  readonly #path: string
  readonly #maxBytes: number

  constructor(path: string, maxBytes = AUDIT_MAX_BYTES) {
    this.#path = path
    this.#maxBytes = maxBytes
  }

  /** Record one entry; a write failure never blocks the request. */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 })
      const info = await stat(this.#path).catch(() => undefined)
      if (info !== undefined && info.size >= this.#maxBytes) {
        await rename(this.#path, `${this.#path}.1`).catch(() => undefined)
      }
      const handle = await open(this.#path, 'a', 0o600)
      try {
        await handle.write(`${JSON.stringify(entry)}\n`)
        await handle.sync()
      } finally {
        await handle.close()
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOSPC' && code !== 'EACCES' && code !== 'EROFS') throw error
    }
  }

  /** Read the most recent entries, oldest first. */
  async recent(limit = 20): Promise<AuditEntry[]> {
    const text = await readFile(this.#path, 'utf8').catch(() => '')
    const entries: AuditEntry[] = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      try {
        const parsed: unknown = JSON.parse(line)
        if (isAuditEntry(parsed)) entries.push(parsed)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    return entries.slice(-Math.max(1, limit))
  }
}
