/**
 * Guardrail tests for the MQDH layered runtime mirror contract and the
 * anonymous read-back readiness gate (marqdo-app-harness#57).
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'

import {
  GITEE_MAX_ATTACHMENT_BYTES,
  GITHUB_RELEASE_PREFIX,
  GITEE_RELEASE_PREFIX,
  S3_RELEASE_PREFIX,
  buildLayeredDescriptor,
  buildRuntimeMirrorInventory,
  layerArchiveName,
  releaseTag,
  validateRuntimeDescriptor,
  validateRuntimeMirrorInventory,
} from '../../../../scripts/tauri/runtime-mirror-contract.mjs'
import {
  classifyFetchFailure,
  verifyReleaseAssets,
  verifyRuntimeMirrors,
  verifyRuntimeSource,
} from '../../../../scripts/tauri/verify-runtime-mirrors.mjs'

const APP_PAYLOAD = Buffer.from('mqdh app layer bytes')
const NODE_PAYLOAD = Buffer.from('mqdh node layer bytes')
const NODE_VERSION = '24.22.3'
const TARGET = 'x86_64-pc-windows-msvc'

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function makeInventory(appPayload = APP_PAYLOAD, nodePayload = NODE_PAYLOAD) {
  const version = '3.1.0-beta.6'
  const tag = releaseTag(version)
  const appSha = digest(appPayload)
  const nodeSha = digest(nodePayload)
  const inventory = buildRuntimeMirrorInventory({
    tag,
    target: TARGET,
    app: {
      version,
      name: layerArchiveName({ role: 'app', version, target: TARGET, sha256: appSha, extension: 'tar.gz' }),
      bytes: appPayload.byteLength,
      sha256: appSha,
    },
    node: {
      version: NODE_VERSION,
      name: layerArchiveName({ role: 'node', nodeVersion: NODE_VERSION, target: TARGET, sha256: nodeSha, extension: 'tar.gz' }),
      bytes: nodePayload.byteLength,
      sha256: nodeSha,
    },
  })
  return { inventory, appPayload, nodePayload }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

function respondWith(inventory: ReturnType<typeof makeInventory>, overrides: Record<string, unknown> = {}): FetchLike {
  return async (url: string) => {
    const override = overrides[url]
    if (override !== undefined) {
      if (override instanceof Error) throw override
      return override as Response
    }
    const asset = inventory.inventory.assets.find(entry => Object.values(entry.urls).includes(url))
    if (!asset) return new Response('not found', { status: 404 })
    const body = asset.role === 'app' ? inventory.appPayload : inventory.nodePayload
    return new Response(body, { status: 200 })
  }
}

function missingSource(inventory: ReturnType<typeof makeInventory>, source: 'github' | 's3' | 'gitee') {
  const overrides: Record<string, unknown> = {}
  for (const asset of inventory.inventory.assets) {
    const url = asset.urls[source]
    if (url) overrides[url] = new Response('missing', { status: 404 })
  }
  return overrides
}

test('builds immutable layer names and the GitHub/S3/Gitee candidate inventory', () => {
  const { inventory } = makeInventory()
  validateRuntimeMirrorInventory(inventory)
  assert.equal(inventory.tag, 'mqdh-v3.1.0-beta.6')
  assert.equal(inventory.target, TARGET)
  const app = inventory.assets.find(asset => asset.role === 'app')
  const node = inventory.assets.find(asset => asset.role === 'node')
  assert.ok(app)
  assert.ok(node)

  assert.match(app.name, /^mqdh-app-3\.1\.0-beta\.6-x86_64-pc-windows-msvc-[0-9a-f]{64}\.tar\.gz$/u)
  assert.match(app.name, new RegExp(app.sha256, 'u'))
  assert.equal(app.urls.github, `${GITHUB_RELEASE_PREFIX}/mqdh-v3.1.0-beta.6/${app.name}`)
  assert.equal(app.urls.s3, `${S3_RELEASE_PREFIX}/mqdh-v3.1.0-beta.6/${app.name}`)
  assert.equal(app.urls.gitee, `${GITEE_RELEASE_PREFIX}/mqdh-v3.1.0-beta.6/${app.name}`)
  assert.deepEqual(app.expectedSources, ['github', 's3', 'gitee'])

  assert.match(node.name, /^mqdh-node-24\.22\.3-x86_64-pc-windows-msvc-[0-9a-f]{64}\.tar\.gz$/u)
  assert.match(node.name, new RegExp(node.sha256, 'u'))
  assert.deepEqual(node.expectedSources, ['github', 's3', 'gitee'])
})

test('embeds a descriptor that matches the exact released tag, basenames and digests', () => {
  const { inventory } = makeInventory()
  const descriptor = buildLayeredDescriptor(inventory)
  assert.equal(descriptor.tag, inventory.tag)
  assert.equal(descriptor.target, inventory.target)
  assert.equal(descriptor.node.version, NODE_VERSION)
  validateRuntimeDescriptor({ descriptor, inventory })

  const app = inventory.assets.find(asset => asset.role === 'app')
  assert.equal(descriptor.url, app?.urls.github)
  assert.deepEqual(descriptor.mirrors, [app?.urls.s3, app?.urls.gitee])
})

test('rejects a descriptor mirror that names a different asset basename or tag', () => {
  const { inventory } = makeInventory()
  const descriptor = buildLayeredDescriptor(inventory)
  const brokenMirror = { ...descriptor, mirrors: [...descriptor.mirrors] }
  brokenMirror.mirrors[0] = (brokenMirror.mirrors[0] ?? '').replace('mqdh-app-', 'mqdh-node-')
  assert.throws(() => validateRuntimeDescriptor({ descriptor: brokenMirror, inventory }), /mirrors differ/u)

  const brokenTag = { ...descriptor }
  brokenTag.tag = 'mqdh-v3.1.0-beta.5'
  assert.throws(() => validateRuntimeDescriptor({ descriptor: brokenTag, inventory }), /descriptor tag/u)

  const brokenDigest = { ...descriptor }
  brokenDigest.sha256 = 'f'.repeat(64)
  assert.throws(() => validateRuntimeDescriptor({ descriptor: brokenDigest, inventory }), /sha256 differs/u)
})

test('omits Gitee for a layer above its attachment ceiling and keeps it out of required sources', () => {
  const sha256 = 'a'.repeat(64)
  const name = layerArchiveName({ role: 'app', version: '3.1.0-beta.6', target: TARGET, sha256, extension: 'tar.gz' })
  const inventory = buildRuntimeMirrorInventory({
    tag: 'mqdh-v3.1.0-beta.6',
    target: TARGET,
    app: { version: '3.1.0-beta.6', name, bytes: GITEE_MAX_ATTACHMENT_BYTES + 1, sha256 },
    node: { version: NODE_VERSION, name: layerArchiveName({ role: 'node', nodeVersion: NODE_VERSION, target: TARGET, sha256, extension: 'tar.gz' }), bytes: 1, sha256 },
  })
  validateRuntimeMirrorInventory(inventory)
  const app = inventory.assets.find(asset => asset.role === 'app')
  assert.equal(app?.urls.gitee, null)
  assert.deepEqual(app?.expectedSources, ['github', 's3'])
  const descriptor = buildLayeredDescriptor(inventory)
  assert.deepEqual(descriptor.mirrors, [app?.urls.s3])
})

test('reports ready only when every expected source returns the exact bytes and digest', async () => {
  const made = makeInventory()
  const report = await verifyRuntimeMirrors(made.inventory, {
    fetchImpl: respondWith(made, {}),
  })
  assert.equal(report.status, 'ready')
  assert.deepEqual(report.sources, {
    github: { expected: 2, verified: 2, missing: 0, mismatch: 0, error: 0 },
    s3: { expected: 2, verified: 2, missing: 0, mismatch: 0, error: 0 },
    gitee: { expected: 2, verified: 2, missing: 0, mismatch: 0, error: 0 },
  })
  for (const asset of report.assets) {
    assert.equal(asset.ready, true)
    assert.deepEqual(asset.sources.map((source: { kind: string }) => source.kind), ['http-ok', 'http-ok', 'http-ok'])
  }
})

test('keeps missing mirror, timeout and digest mismatch as distinct not-ready statuses', async () => {
  const made = makeInventory()
  const app = made.inventory.assets.find(asset => asset.role === 'app')
  const node = made.inventory.assets.find(asset => asset.role === 'node')
  assert.ok(app && node)
  const timeout = Object.assign(new Error('operation timed out'), { name: 'TimeoutError' })
  const unreachable = Object.assign(new Error('getaddrinfo ENOTFOUND s3.cflmy.cn'), { code: 'ENOTFOUND' })
  const wrongBytes = Buffer.from('mqdh app layer bytez')
  assert.equal(wrongBytes.byteLength, made.appPayload.byteLength)

  const report = await verifyRuntimeMirrors(made.inventory, {
    fetchImpl: respondWith(made, {
      [app.urls.github]: timeout,
      [app.urls.s3]: new Response('missing', { status: 404 }),
      [app.urls.gitee ?? 'missing-gitee-url']: new Response(wrongBytes, { status: 200 }),
      [node.urls.github]: unreachable,
    }),
  })
  assert.equal(report.status, 'not-ready')
  const appSources = report.assets.find(asset => asset.role === 'app')?.sources ?? []
  assert.deepEqual(appSources.map(source => source.kind), ['timeout', 'http-404', 'digest-mismatch'])
  const nodeSources = report.assets.find(asset => asset.role === 'node')?.sources ?? []
  assert.equal(nodeSources[0]?.kind, 'unreachable')
  assert.equal(nodeSources[1]?.status, 'verified')
  assert.equal(report.assets.find(asset => asset.role === 'app')?.ready, false)
  assert.equal(report.assets.find(asset => asset.role === 'node')?.ready, false)
})

test('fails closed on a size mismatch shorter than the declared bytes', async () => {
  const made = makeInventory()
  const app = made.inventory.assets.find(asset => asset.role === 'app')
  assert.ok(app)
  const record = await verifyRuntimeSource(
    { source: 's3', url: app.urls.s3, expected: app },
    {
      fetchImpl: async () => new Response(made.appPayload.subarray(0, 4), { status: 200 }),
    },
  )
  assert.equal(record.status, 'mismatch')
  assert.equal(record.kind, 'size-mismatch')
  assert.equal(record.bytes, 4)
})

test('classifies network failures and scopes readiness to the requested sources', async () => {
  const made = makeInventory()
  // A release coordinator verifying only GitHub must not be blocked by an
  // unpublished domestic mirror, while the full check still fails closed.
  const githubOnly = await verifyRuntimeMirrors(made.inventory, {
    sources: ['github'],
    fetchImpl: respondWith(made, {}),
  })
  assert.equal(githubOnly.status, 'ready')
  assert.deepEqual(Object.keys(githubOnly.sources), ['github'])

  const s3Missing = await verifyRuntimeMirrors(made.inventory, {
    sources: ['s3'],
    fetchImpl: respondWith(made, missingSource(made, 's3')),
  })
  assert.equal(s3Missing.status, 'not-ready')

  assert.equal(classifyFetchFailure(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } })), 'unreachable')
  assert.equal(classifyFetchFailure(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), 'timeout')
  assert.equal(classifyFetchFailure(new Error('weird failure')), 'network-error')
})

interface MutableReleaseAsset {
  name: string
  size: number
  digest: string
}

function releaseJson(inventory: ReturnType<typeof makeInventory>['inventory']) {
  return {
    tag_name: inventory.tag,
    assets: inventory.assets.map(asset => ({ name: asset.name, size: asset.bytes, digest: `sha256:${asset.sha256}` })) as MutableReleaseAsset[],
  }
}

test('verifies the published release assets against the build inventory', async () => {
  const made = makeInventory()
  const report = await verifyRuntimeMirrors(made.inventory, {
    fetchImpl: respondWith(made, {}),
    release: releaseJson(made.inventory),
  })
  assert.equal(report.status, 'ready')
  assert.equal(report.release?.status, 'verified')
  assert.deepEqual(report.release?.assets.map(asset => asset.kind), ['release-digest-verified', 'release-digest-verified'])

  const missing = releaseJson(made.inventory)
  missing.assets = missing.assets.slice(1)
  const missingReport = await verifyRuntimeMirrors(made.inventory, {
    fetchImpl: respondWith(made, {}),
    release: missing,
  })
  assert.equal(missingReport.status, 'not-ready')
  assert.equal(missingReport.release?.assets.find(asset => asset.role === 'app')?.kind, 'release-asset-missing')

  const renamed = releaseJson(made.inventory)
  const renamedApp = renamed.assets[0]!
  renamed.assets[0] = { ...renamedApp, name: renamedApp.name.replace('mqdh-app-', 'mqdh-node-') }
  const renamedReport = await verifyRuntimeMirrors(made.inventory, {
    fetchImpl: respondWith(made, {}),
    release: renamed,
  })
  assert.equal(renamedReport.status, 'not-ready')
  assert.equal(renamedReport.release?.status, 'not-ready')

  const wrongSize = releaseJson(made.inventory)
  wrongSize.assets[0]!.size -= 1
  assert.equal(verifyReleaseAssets(made.inventory, wrongSize).assets[0]?.kind, 'release-size-mismatch')
})
