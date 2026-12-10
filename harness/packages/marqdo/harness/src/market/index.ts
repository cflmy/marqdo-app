/**
 * The rebuildable market index projection.
 *
 * A refresh reads the user's sources, discovers current entries, compares them
 * with the previous projection and retains the last good entries for a source
 * that failed. The index is never an authority: capability identity is the
 * installed payload digest, and project identity remains the CLI lock.
 *
 * @module @marqdo/mqdh-harness/market/index
 */

import { open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MdhLayout } from '../core/home.ts'
import { digestBytes, readJson, writeJsonAtomic } from '../core/fsx.ts'
import { withLock } from '../core/lock.ts'
import type { EgressClient } from '../network/client.ts'
import { parseMarketConfig, readMarketConfig, serializeMarketConfig, writeMarketConfig } from './config.ts'
import type { MarketConfig, MarketSourceConfig } from './config.ts'
import { parseMarketIndex } from './contract.ts'
import type { MarketEntry, MarketIndex, MarketSourceState } from './contract.ts'
import { discoverSource } from './discovery.ts'
import { MARKET_ERROR, MarketError } from './errors.ts'

/** One market change event. */
export interface MarketEvent {
  readonly at: string
  readonly type: 'market.changed'
  readonly source_id: string | null
  readonly changes: readonly { readonly key: string; readonly change: 'new' | 'changed' | 'stale' }[]
}

/** Build an empty projection before the first refresh. */
function emptyIndex(config: MarketConfig): MarketIndex {
  return {
    schema: 'marqdo.mqdh.market.index',
    schema_version: 1,
    generated_at: new Date(0).toISOString(),
    config_digest: digestBytes(JSON.stringify(serializeMarketConfig(config))),
    sources: config.sources.map(source => ({
      id: source.id,
      status: 'never',
      checked_at: new Date(0).toISOString(),
      error: null,
      warnings: [],
      entries: 0,
    })),
    entries: [],
  }
}

/** Stable digest of the source selection. */
function configDigest(config: MarketConfig): string {
  return digestBytes(JSON.stringify(serializeMarketConfig(config)))
}

/** Mark a discovered entry relative to the previous projection. */
function applyChange(entry: MarketEntry, previous: MarketEntry | undefined, now: string): MarketEntry {
  const changed = previous !== undefined && (
    previous.version !== entry.version || previous.asset.sha256 !== entry.asset.sha256
  )
  return {
    ...entry,
    change: previous === undefined ? 'new' : changed ? 'changed' : 'unchanged',
    first_seen_at: previous?.first_seen_at ?? now,
    last_seen_at: now,
  }
}

/** Keep a removed entry visible as stale without making it installable. */
function staleEntry(entry: MarketEntry, now: string): MarketEntry {
  return {
    ...entry,
    availability: 'stale',
    change: 'stale',
    unavailable_reason: '条目已从来源移除；已安装版本与项目引用不受影响',
    last_seen_at: now,
  }
}

/** Append one bounded local change event. */
async function appendEvent(path: string, event: MarketEvent): Promise<void> {
  const handle = await open(path, 'a', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(event)}\n`)
  } finally {
    await handle.close()
  }
}

/** The market index service. */
export class MarketIndexService {
  readonly #layout: MdhLayout
  readonly #network: EgressClient

  constructor(layout: MdhLayout, network: EgressClient) {
    this.#layout = layout
    this.#network = network
  }

  /** Read the effective source configuration on every call. */
  async config(): Promise<MarketConfig> {
    return await readMarketConfig(join(this.#layout.config, 'market.json'), this.#network.config.releaseAuthority)
  }

  /** Replace the source configuration after validation. */
  async saveConfig(config: MarketConfig): Promise<void> {
    await writeMarketConfig(join(this.#layout.config, 'market.json'), config)
  }

  /** Add one source and persist the configuration. */
  async addSource(source: MarketSourceConfig): Promise<MarketConfig> {
    const config = await this.config()
    if (config.sources.some(existing => existing.id === source.id)) {
      throw new MarketError(MARKET_ERROR.sourceDuplicate, `market source already exists: ${source.id}`)
    }
    const updated: MarketConfig = { ...config, sources: [...config.sources, source] }
    await this.saveConfig(updated)
    return updated
  }

  /** Remove one source and persist the configuration. */
  async removeSource(id: string): Promise<MarketConfig> {
    const config = await this.config()
    if (!config.sources.some(source => source.id === id)) {
      throw new MarketError(MARKET_ERROR.sourceUnknown, `unknown market source: ${id}`)
    }
    const updated: MarketConfig = { ...config, sources: config.sources.filter(source => source.id !== id) }
    await this.saveConfig(updated)
    return updated
  }

  /** Read the last projection; a corrupt rebuildable index is ignored. */
  async current(): Promise<MarketIndex> {
    const raw = await readJson<Record<string, unknown>>(this.#layout.marketIndex)
    if (raw === undefined) return emptyIndex(await this.config())
    try {
      return parseMarketIndex(raw)
    } catch {
      // The market index is a rebuildable projection; a corrupt file is replaced on the next refresh.
      return emptyIndex(await this.config())
    }
  }

  /** Read one entry from the current projection. */
  async entry(key: string): Promise<MarketEntry | undefined> {
    return (await this.current()).entries.find(entry => entry.key === key)
  }

  /** Read recent change events, newest last. */
  async events(limit = 50): Promise<MarketEvent[]> {
    let text = ''
    try {
      text = await readFile(this.#layout.marketEvents, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return []
    }
    const events: MarketEvent[] = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      try {
        const parsed: unknown = JSON.parse(line)
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          const record = parsed as Record<string, unknown>
          if (record.type === 'market.changed' && typeof record.at === 'string' && Array.isArray(record.changes)) {
            events.push({
              at: record.at,
              type: 'market.changed',
              source_id: typeof record.source_id === 'string' ? record.source_id : null,
              changes: record.changes.flatMap((change) => {
                if (typeof change !== 'object' || change === null) return []
                const item = change as Record<string, unknown>
                if (typeof item.key !== 'string') return []
                const kind = item.change
                if (kind !== 'new' && kind !== 'changed' && kind !== 'stale') return []
                return [{ key: item.key, change: kind }]
              }),
            })
          }
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    return events.slice(-Math.max(1, limit))
  }

  /**
   * Refresh the projection from every configured source.
   *
   * A fresh cache is returned unless `force` is set. A failed source retains
   * its last entries and reports `stale`; an offline Gitea source reports
   * `offline`. The write is atomic and serialized with other refreshes.
   * @param options - force bypasses the TTL cache.
   * @returns the projection written to disk.
   */
  async refresh(options: { force?: boolean } = {}): Promise<MarketIndex> {
    return await withLock(join(this.#layout.market, 'refresh.lock'), async () => {
      const config = await this.config()
      const digest = configDigest(config)
      const cached = await this.current()
      const generated = Date.parse(cached.generated_at)
      const fresh = cached.config_digest === digest
        && Number.isFinite(generated)
        && Date.now() - generated < config.cache_ttl_ms
      if (options.force !== true && fresh) return cached
      const offline = config.offline || this.#network.config.offline
      const now = new Date().toISOString()
      const previousByKey = new Map(cached.entries.map(entry => [entry.key, entry]))
      const configured = new Set(config.sources.map(source => source.id))
      const successful = new Set<string>()
      const states: MarketSourceState[] = []
      const entries: MarketEntry[] = []
      const emitted = new Set<string>()
      for (const source of config.sources) {
        try {
          const discovery = await discoverSource(source, this.#network, {
            offline,
            now: () => new Date(now),
          })
          successful.add(source.id)
          for (const entry of discovery.entries) {
            const applied = applyChange(entry, previousByKey.get(entry.key), now)
            entries.push(applied)
            emitted.add(entry.key)
          }
          states.push({
            id: source.id,
            status: 'ok',
            checked_at: now,
            error: null,
            warnings: discovery.warnings,
            entries: discovery.entries.length,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const status = offline && (source.kind === 'gitea' || source.kind === 'github') ? 'offline' : 'stale'
          states.push({
            id: source.id,
            status,
            checked_at: now,
            error: message.slice(0, 300),
            warnings: [],
            entries: cached.entries.filter(entry => entry.source_id === source.id).length,
          })
          for (const entry of cached.entries) {
            if (entry.source_id !== source.id || emitted.has(entry.key)) continue
            entries.push({ ...entry, change: 'unchanged', availability: entry.availability })
            emitted.add(entry.key)
          }
        }
      }
      for (const previous of cached.entries) {
        if (emitted.has(previous.key)) continue
        if (!configured.has(previous.source_id)) continue
        if (!successful.has(previous.source_id)) continue
        entries.push(staleEntry(previous, now))
        emitted.add(previous.key)
      }
      entries.sort((left, right) => (
        left.kind.localeCompare(right.kind, 'en')
        || left.source_id.localeCompare(right.source_id, 'en')
        || left.name.localeCompare(right.name, 'en')
        || left.version.localeCompare(right.version, 'en')
      ))
      const index: MarketIndex = {
        schema: 'marqdo.mqdh.market.index',
        schema_version: 1,
        generated_at: now,
        config_digest: digest,
        sources: states,
        entries,
      }
      const changes: { key: string; change: 'new' | 'changed' | 'stale' }[] = []
      for (const entry of entries) {
        const previous = previousByKey.get(entry.key)
        const before = previous === undefined ? null : `${previous.version}:${previous.asset.sha256}`
        const after = `${entry.version}:${entry.asset.sha256}`
        if (entry.change === 'new') {
          changes.push({ key: entry.key, change: 'new' })
        } else if (entry.change === 'stale' && previous?.availability !== 'stale') {
          changes.push({ key: entry.key, change: 'stale' })
        } else if (entry.change === 'changed' && before !== after) {
          changes.push({ key: entry.key, change: 'changed' })
        } else if (previous !== undefined && previous.availability !== entry.availability && entry.availability === 'stale') {
          changes.push({ key: entry.key, change: 'stale' })
        }
      }
      await writeJsonAtomic(this.#layout.marketIndex, index, 0o600)
      if (changes.length > 0) {
        await appendEvent(this.#layout.marketEvents, { at: now, type: 'market.changed', source_id: null, changes })
      }
      return index
    })
  }

  /**
   * Parse and persist a raw market configuration (Web source editing).
   * @param raw - raw configuration object.
   * @returns the validated and persisted configuration.
   */
  async replaceConfig(raw: unknown): Promise<MarketConfig> {
    const config = parseMarketConfig(raw)
    await this.saveConfig(config)
    return config
  }
}
