#!/usr/bin/env node
/**
 * Anonymous read-back readiness gate for the MQDH layered runtime mirrors.
 *
 * Input is the `runtime-mirrors-<target>.json` inventory emitted by
 * `runtime-dependency.mjs` for one build. For every layer and every candidate
 * source (GitHub primary, S3 domestic mirror, Gitee mirror when eligible) the
 * gate performs an anonymous HTTPS GET, hashes the streamed bytes and requires
 * the exact byte length and SHA-256 recorded in the inventory.
 *
 * The gate never treats reachability as readiness: a 404, a truncated body, a
 * wrong digest, a timeout and a network failure are distinct statuses. The
 * report is written before exiting, so a mirror that has not been published yet
 * is recorded as not-ready and can be re-verified after an idempotent re-upload
 * of the same bytes (marqdo-app-harness#57).
 *
 * Usage:
 *   node scripts/tauri/verify-runtime-mirrors.mjs \
 *     --inventory .ci/runtime-mirrors-x86_64-unknown-linux-gnu.json \
 *     [--out .ci/runtime-mirror-readiness.json] \
 *     [--release-json release.json] \
 *     [--sources github,s3,gitee] [--timeout-ms 180000] [--allow-missing]
 *
 * Exit status is 0 only when every expected source verified. `--allow-missing`
 * writes the not-ready report and exits 0 so a release coordinator can inspect
 * the missing bytes instead of aborting the whole pipeline.
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  RUNTIME_SOURCES,
  isTrustedRuntimeUrl,
  runtimeSource,
  validateRuntimeMirrorInventory,
} from './runtime-mirror-contract.mjs'

export const RUNTIME_MIRROR_READINESS_SCHEMA = 'marqdo.mqdh.runtime-mirror-readiness'
export const RUNTIME_MIRROR_READINESS_SCHEMA_VERSION = 1
export const DEFAULT_TIMEOUT_MS = 180_000

/** Map an HTTP status to the readiness vocabulary, keeping 404 distinct. */
export function classifyHttpStatus(status) {
  if (status === 404) return 'http-404'
  if (Number.isInteger(status) && status >= 200 && status < 300) return 'http-ok'
  return `http-${status}`
}

/**
 * Map a fetch rejection to a stable failure kind. Timeouts are reported as
 * `timeout` so an unreachable GitHub primary is distinguishable from a mirror
 * that answered HTTP 404 (the marqdo-app-harness#57 regression).
 */
export function classifyFetchFailure(error) {
  const name = typeof error?.name === 'string' ? error.name : ''
  const code = String(error?.cause?.code ?? error?.code ?? '')
  if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return 'timeout'
  }
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE'].includes(code)) {
    return 'unreachable'
  }
  return 'network-error'
}

/**
 * Read back one candidate URL and classify the outcome.
 *
 * @param {{ source: string, url: string, expected: { name: string, bytes: number, sha256: string } }} candidate
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<object>} one source record for the readiness report.
 */
export async function verifyRuntimeSource(candidate, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const { source, url, expected } = candidate
  const base = { source, url, httpStatus: null, bytes: null, sha256: null, kind: null, message: null }
  const started = Date.now()
  if (!isTrustedRuntimeUrl(url) || runtimeSource(url) !== source) {
    return { ...base, status: 'error', kind: 'untrusted-url', durationMs: Date.now() - started }
  }
  try {
    const response = await fetchImpl(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/octet-stream', 'user-agent': 'marqdo-runtime-mirror-readiness/1' },
    })
    if (!response.ok || !response.body) {
      return {
        ...base,
        status: 'missing',
        kind: classifyHttpStatus(response.status),
        httpStatus: response.status,
        durationMs: Date.now() - started,
      }
    }
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of response.body) {
      const buffer = Buffer.from(chunk)
      bytes += buffer.byteLength
      if (bytes > expected.bytes) break
      hash.update(buffer)
    }
    const sha256 = hash.digest('hex')
    if (bytes !== expected.bytes) {
      return {
        ...base,
        status: 'mismatch',
        kind: 'size-mismatch',
        httpStatus: response.status,
        bytes,
        sha256,
        durationMs: Date.now() - started,
      }
    }
    if (sha256 !== expected.sha256) {
      return {
        ...base,
        status: 'mismatch',
        kind: 'digest-mismatch',
        httpStatus: response.status,
        bytes,
        sha256,
        durationMs: Date.now() - started,
      }
    }
    return {
      ...base,
      status: 'verified',
      kind: 'http-ok',
      httpStatus: response.status,
      bytes,
      sha256,
      durationMs: Date.now() - started,
    }
  } catch (error) {
    return {
      ...base,
      status: 'error',
      kind: classifyFetchFailure(error),
      message: redactFailure(error),
      durationMs: Date.now() - started,
    }
  }
}

/** Keep connection diagnostics without echoing signed redirect queries. */
function redactFailure(error) {
  const message = typeof error?.message === 'string' ? error.message : ''
  return message.replace(/https?:\/\/[^\s]+/gu, match => match.split(/[?#]/u, 1)[0]).slice(0, 200)
}

/**
 * Compare the build inventory with the assets actually published on the
 * GitHub Release. The API digest is authoritative when present; the exact byte
 * length is always checked. This is the build-output-versus-release gate that
 * catches a renamed or rebuilt layer before operators record a release ready.
 */
export function verifyReleaseAssets(inventory, release) {
  validateRuntimeMirrorInventory(inventory)
  if (!release || typeof release !== 'object') throw new Error('release JSON must be an object')
  const published = Array.isArray(release.assets) ? release.assets : []
  const byName = new Map(published.map(asset => [asset?.name, asset]))
  const assets = inventory.assets.map(asset => {
    const match = byName.get(asset.name)
    if (!match) {
      return { role: asset.role, name: asset.name, status: 'missing', kind: 'release-asset-missing', bytes: null, sha256: null }
    }
    const bytes = Number(match.size)
    const digest = typeof match.digest === 'string' ? match.digest.replace(/^sha256:/u, '').toLowerCase() : null
    if (!Number.isSafeInteger(bytes) || bytes !== asset.bytes) {
      return { role: asset.role, name: asset.name, status: 'mismatch', kind: 'release-size-mismatch', bytes, sha256: digest }
    }
    if (digest !== null && digest !== asset.sha256) {
      return { role: asset.role, name: asset.name, status: 'mismatch', kind: 'release-digest-mismatch', bytes, sha256: digest }
    }
    return {
      role: asset.role,
      name: asset.name,
      status: 'verified',
      kind: digest === null ? 'release-size-verified' : 'release-digest-verified',
      bytes,
      sha256: digest,
    }
  })
  return {
    tag: release.tag_name ?? inventory.tag,
    status: assets.every(asset => asset.status === 'verified') ? 'verified' : 'not-ready',
    assets,
  }
}

/**
 * Verify every expected source for every layer in the inventory.
 *
 * @param {object} inventory the build inventory (`runtime-mirrors-<target>.json`).
 * @param {{ fetchImpl?: typeof fetch, sources?: string[], timeoutMs?: number, release?: object }} [options]
 * @returns {Promise<object>} schema-tagged readiness report; `status` is `ready`
 *   only when every expected source verified and, when supplied, the published
 *   release assets match the build inventory.
 */
export async function verifyRuntimeMirrors(inventory, { fetchImpl = fetch, sources = RUNTIME_SOURCES, timeoutMs = DEFAULT_TIMEOUT_MS, release = null } = {}) {
  validateRuntimeMirrorInventory(inventory)
  if (release !== null && release !== undefined) validateReleaseShape(release)
  const requested = [...new Set(sources)]
  for (const source of requested) {
    if (!RUNTIME_SOURCES.includes(source)) throw new Error(`unknown runtime mirror source: ${source}`)
  }
  const checks = []
  for (const asset of inventory.assets) {
    for (const source of requested) {
      if (!asset.expectedSources.includes(source)) continue
      checks.push({ asset, source })
    }
  }
  const records = await Promise.all(checks.map(async ({ asset, source }) => ({
    role: asset.role,
    name: asset.name,
    bytes: asset.bytes,
    sha256: asset.sha256,
    expected: asset.expectedSources,
    source: await verifyRuntimeSource(
      { source, url: asset.urls[source], expected: asset },
      { fetchImpl, timeoutMs },
    ),
  })))
  const assets = inventory.assets.map(asset => {
    const own = records.filter(record => record.role === asset.role)
    return {
      role: asset.role,
      name: asset.name,
      bytes: asset.bytes,
      sha256: asset.sha256,
      expected: asset.expectedSources.filter(source => requested.includes(source)),
      ready: own.length > 0 && own.every(record => record.source.status === 'verified')
        && own.length === asset.expectedSources.filter(source => requested.includes(source)).length,
      sources: own.map(record => record.source),
    }
  })
  const sourceSummary = {}
  for (const source of requested) {
    const own = records.filter(record => record.source.source === source).map(record => record.source)
    sourceSummary[source] = {
      expected: own.length,
      verified: own.filter(record => record.status === 'verified').length,
      missing: own.filter(record => record.status === 'missing').length,
      mismatch: own.filter(record => record.status === 'mismatch').length,
      error: own.filter(record => record.status === 'error').length,
    }
  }
  const releaseCheck = release === null || release === undefined ? null : verifyReleaseAssets(inventory, release)
  const ready = assets.every(asset => asset.ready) && records.length > 0 && (releaseCheck === null || releaseCheck.status === 'verified')
  return {
    schema: RUNTIME_MIRROR_READINESS_SCHEMA,
    schema_version: RUNTIME_MIRROR_READINESS_SCHEMA_VERSION,
    generated_at: new Date().toISOString(),
    tag: inventory.tag,
    target: inventory.target,
    status: ready ? 'ready' : 'not-ready',
    requestedSources: requested,
    assets,
    sources: sourceSummary,
    release: releaseCheck,
  }
}

function validateReleaseShape(release) {
  if (!Array.isArray(release.assets)) throw new Error('release JSON must carry an assets array')
  for (const asset of release.assets) {
    if (typeof asset?.name !== 'string' || !Number.isSafeInteger(Number(asset.size))) {
      throw new Error('release asset entries must carry a name and integer size')
    }
  }
}

function parseArgs(argv) {
  const options = { sources: [...RUNTIME_SOURCES], inventory: null, out: null, releaseJson: null, timeoutMs: DEFAULT_TIMEOUT_MS, allowMissing: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--inventory') options.inventory = argv[++index]
    else if (arg === '--out') options.out = argv[++index]
    else if (arg === '--sources') options.sources = String(argv[++index]).split(',').map(value => value.trim()).filter(Boolean)
    else if (arg === '--release-json') options.releaseJson = argv[++index]
    else if (arg === '--timeout-ms') options.timeoutMs = Number(argv[++index])
    else if (arg === '--allow-missing') options.allowMissing = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!options.inventory) throw new Error('--inventory is required')
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs <= 0) throw new Error('--timeout-ms must be a positive integer')
  return options
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const inventory = JSON.parse(readFileSync(resolve(options.inventory), 'utf8'))
  const release = options.releaseJson === null ? null : JSON.parse(readFileSync(resolve(options.releaseJson), 'utf8'))
  const report = await verifyRuntimeMirrors(inventory, {
    sources: options.sources,
    timeoutMs: options.timeoutMs,
    release,
  })
  const json = `${JSON.stringify(report, null, 2)}\n`
  if (options.out) writeFileSync(resolve(options.out), json)
  process.stdout.write(json)
  for (const asset of report.assets) {
    for (const record of asset.sources) {
      const readback = record.bytes === null ? '-' : `${record.bytes} B ${String(record.sha256).slice(0, 12)}…`
      process.stderr.write(`verify-runtime-mirrors: ${asset.role} ${record.source} ${record.status} ${record.kind} ${readback}\n`)
    }
  }
  if (report.release) {
    for (const asset of report.release.assets) {
      process.stderr.write(`verify-runtime-mirrors: release ${asset.role} ${asset.status} ${asset.kind}\n`)
    }
  }
  if (report.status !== 'ready') {
    process.stderr.write(`verify-runtime-mirrors: ${report.tag} ${report.target} is not ready; publish or mirror the missing bytes and re-run\n`)
    if (!options.allowMissing) process.exitCode = 1
  }
}

if (import.meta.main) {
  main().catch(error => {
    process.stderr.write(`verify-runtime-mirrors: FAIL: ${error?.message ?? error}\n`)
    process.exitCode = 1
  })
}
