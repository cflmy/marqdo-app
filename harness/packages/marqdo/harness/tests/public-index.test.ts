/**
 * Public release index (`current.json` + immutable snapshot) consumption,
 * cold install, corrupted index/snapshot rejection, freshness checks,
 * mirror failure handling, rollback and user-data preservation (#34).
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ensureMdhHome } from '../src/core/home.ts'
import { AppUpdater, UpdateError } from '../src/distribution/updater.ts'
import { EgressClient } from '../src/network/client.ts'
import { detectPlatform } from '../src/platform/detect.ts'
import {
  assetNameFor, channelForVersion, signAppReleaseManifest,
} from '../src/release/manifest.ts'
import type { AppReleaseManifest } from '../src/release/manifest.ts'
import { fetchPublicSnapshot, PublicIndexError } from '../src/release/public-index.ts'
import { discoverAppRelease } from '../src/release/gitea.ts'

const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

const SOURCE = '21300cb4d30651d9c14040c663feb33a8a9ef3a9'
const UPSTREAM = '4b399c39a6d1479cd84ca591b4d7c88e24d38a96'

/** Build one signed application archive and manifest for public-index tests. */
async function buildPublicRelease(options: {
  root: string
  version: string
  target: string
}): Promise<{
  version: string
  tag: string
  assetName: string
  archive: Buffer
  archiveSha256: string
  manifestText: string
  manifestSha256: string
  sigText: string
  sigSha256: string
}> {
  const dir = join(options.root, `pub-${options.version}`)
  await mkdir(join(dir, 'scripts'), { recursive: true })
  await mkdir(join(dir, 'apps', 'cli', 'lib'), { recursive: true })
  await mkdir(join(dir, 'packages', 'marqdo', 'harness'), { recursive: true })
  await writeFile(join(dir, 'SOURCE_SHA'), `${SOURCE}\n`)
  await writeFile(join(dir, 'packages', 'marqdo', 'harness', 'package.json'), JSON.stringify({
    name: '@marqdo/mqdh-harness',
    version: options.version,
  }))
  await writeFile(join(dir, 'scripts', 'mqdh.mjs'), `console.log(${JSON.stringify(`mqdh ${options.version}`)})\n`)
  await writeFile(join(dir, 'apps', 'cli', 'lib', 'bin.js'), 'export {}\n')
  const assetName = assetNameFor(options.version, options.target)
  const archivePath = join(options.root, assetName)
  execFileSync('tar', ['-czf', archivePath, '-C', options.root, `pub-${options.version}`])
  const archive = await readFile(archivePath)
  const archiveSha256 = createHash('sha256').update(archive).digest('hex')
  const unsigned: Omit<AppReleaseManifest, 'signature'> = {
    schema: 'marqdo.mqdh.release',
    schema_version: 1,
    app: {
      name: 'marqdo-harness',
      command: 'mqdh',
      version: options.version,
      source_sha: SOURCE,
      dsh_upstream_sha: UPSTREAM,
      node: process.version,
    },
    platform: { target: options.target, os: 'linux', arch: 'x64', min_glibc: '2.0', minimum_os: null },
    channel: channelForVersion(options.version),
    asset: { name: assetName, size: archive.byteLength, sha256: archiveSha256, target: options.target },
    compatibility: { cli: '>=3.0.0-rc.6 <4.0.0', bundle: '>=0.1.0', protocols: { analysis: 'marqdo.analysis', observation: 'marqdo.observation' }, node: '>=20.0.0' },
    known_limits: [],
    published_at: new Date().toISOString(),
  }
  const signed = signAppReleaseManifest(unsigned, privateKey, publicKey)
  const manifestText = JSON.stringify(signed)
  const sigText = JSON.stringify({
    algorithm: 'ed25519',
    key_id: signed.signature?.key_id,
    value: signed.signature?.value,
  })
  return {
    version: options.version,
    tag: `mqdh-v${options.version}`,
    assetName,
    archive,
    archiveSha256,
    manifestText,
    manifestSha256: createHash('sha256').update(manifestText, 'utf8').digest('hex'),
    sigText,
    sigSha256: createHash('sha256').update(sigText, 'utf8').digest('hex'),
  }
}

test('public release index supports cold install, upgrade, rollback, and preserves MQDH_HOME user data', async () => {
  const target = (await detectPlatform()).target
  const root = await mkdtemp(join(tmpdir(), 'mqdh-pub-idx-'))
  const v1 = await buildPublicRelease({ root, version: '9.0.0', target })
  const v2 = await buildPublicRelease({ root, version: '10.0.0', target })
  const vWithdrawn = await buildPublicRelease({ root, version: '11.0.0', target })

  let origin = ''
  const files = new Map<string, { contentType: string; body: Buffer }>()
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/'
    const found = files.get(path)
    if (found === undefined) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200, { 'content-type': found.contentType, 'content-length': found.body.byteLength })
    res.end(found.body)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  origin = `http://127.0.0.1:${port}`

  const toReleaseEntry = (rel: Awaited<ReturnType<typeof buildPublicRelease>>) => {
    const manifestPath = `/releases/${rel.tag}/mqdh-release.json`
    const sigPath = `/releases/${rel.tag}/mqdh-release.json.sig`
    const archivePath = `/releases/${rel.tag}/${rel.assetName}`
    files.set(manifestPath, { contentType: 'application/json', body: Buffer.from(rel.manifestText) })
    files.set(sigPath, { contentType: 'application/json', body: Buffer.from(rel.sigText) })
    files.set(archivePath, { contentType: 'application/octet-stream', body: rel.archive })
    return {
      release_id: `app-harness-${rel.version}`,
      component_id: 'app-harness',
      version: rel.version,
      tag: rel.tag,
      channel: 'stable',
      source_sha: SOURCE,
      release_url: `${origin}/releases/tag/${rel.tag}`,
      distribution_state: 'available',
      published_at: new Date().toISOString(),
      assets: [
        {
          name: 'mqdh-release.json',
          size: Buffer.byteLength(rel.manifestText),
          sha256: rel.manifestSha256,
          target: 'source',
          kind: 'evidence',
          download_url: `${origin}${manifestPath}`,
          platform_status: 'not-applicable',
        },
        {
          name: 'mqdh-release.json.sig',
          size: Buffer.byteLength(rel.sigText),
          sha256: rel.sigSha256,
          target: 'source',
          kind: 'evidence',
          download_url: `${origin}${sigPath}`,
          platform_status: 'not-applicable',
        },
        {
          name: rel.assetName,
          size: rel.archive.byteLength,
          sha256: rel.archiveSha256,
          target,
          kind: 'archive',
          download_url: `${origin}${archivePath}`,
          platform_status: 'supported',
        },
      ],
    }
  }

  const nowIso = new Date().toISOString()
  const snapshotBody = Buffer.from(JSON.stringify({
    schema_version: 1,
    generated_at: nowIso,
    snapshot_revision: 42,
    withdrawals: ['app-harness-11.0.0'],
    releases: [toReleaseEntry(v1), toReleaseEntry(v2), toReleaseEntry(vWithdrawn)],
  }))
  const snapshotSha = createHash('sha256').update(snapshotBody).digest('hex')
  const snapshotPath = `/data/snapshots/${snapshotSha}.json`
  files.set(snapshotPath, { contentType: 'application/json', body: snapshotBody })
  files.set('/data/current.json', {
    contentType: 'application/json',
    body: Buffer.from(JSON.stringify({
      schema_version: 1,
      revision: 42,
      sha256: snapshotSha,
      snapshot: snapshotPath,
      verified_at: nowIso,
    })),
  })

  try {
    const layout = await ensureMdhHome(join(root, 'home'))
    const installRoot = join(root, 'install')
    // Seed user data under MQDH_HOME to prove install/upgrade/rollback preserve it untouched.
    await writeFile(join(layout.knowledgeSources, 'user-note.md'), '# Private User Note\n')
    await writeFile(join(layout.harness, 'session-marker.json'), '{"keep":true}\n')
    await writeFile(join(layout.runs, 'keep-run.json'), '{"run_id":"keep-run"}\n')

    const network = await EgressClient.open(layout, {
      releaseAuthority: origin,
      allowLoopback: [`127.0.0.1:${port}`],
      audit: false,
    })
    const updater = new AppUpdater({
      layout,
      network,
      installRoot,
      publicKeyPem: publicKey,
      publicIndexOrigin: origin,
      checkIntervalMs: 0,
    })

    // Withdrawn 11.0.0 is excluded; latest discovered is 10.0.0.
    const checked = await updater.check({ force: true })
    assert.equal(checked.latest?.version, '10.0.0')
    assert.equal(checked.latest?.signature, 'verified')
    assert.equal(checked.update_available, true)

    // Cold install v1 (9.0.0), upgrade to v2 (10.0.0), then roll back to v1 (9.0.0).
    await assert.rejects(updater.install({ confirm: false, version: '9.0.0' }), UpdateError)
    const cold = await updater.install({ confirm: true, version: '9.0.0' })
    assert.equal(cold.current?.version, '9.0.0')
    const upgraded = await updater.install({ confirm: true, version: '10.0.0' })
    assert.equal(upgraded.current?.version, '10.0.0')
    const rolled = await updater.rollback({ confirm: true })
    assert.equal(rolled.version, '9.0.0')

    // User data under MQDH_HOME is completely preserved.
    assert.equal(await readFile(join(layout.knowledgeSources, 'user-note.md'), 'utf8'), '# Private User Note\n')
    assert.equal(await readFile(join(layout.harness, 'session-marker.json'), 'utf8'), '{"keep":true}\n')
    assert.equal(await readFile(join(layout.runs, 'keep-run.json'), 'utf8'), '{"run_id":"keep-run"}\n')
  } finally {
    server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('corrupted current.json, tampered snapshot, and expired/future timestamps fail closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-pub-bad-'))
  let mode: 'bad-json' | 'bad-path' | 'tampered-snap' | 'expired' | 'future' = 'bad-json'
  const goodSnap = Buffer.from(JSON.stringify({ schema_version: 1, generated_at: new Date().toISOString(), releases: [] }))
  const goodSha = createHash('sha256').update(goodSnap).digest('hex')
  const expiredIso = '2020-01-01T00:00:00Z'
  const expiredSnap = Buffer.from(JSON.stringify({ schema_version: 1, generated_at: expiredIso, releases: [] }))
  const expiredSha = createHash('sha256').update(expiredSnap).digest('hex')
  const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
  const futureSnap = Buffer.from(JSON.stringify({ schema_version: 1, generated_at: futureIso, releases: [] }))
  const futureSha = createHash('sha256').update(futureSnap).digest('hex')

  const server = createServer((req, res) => {
    const path = req.url ?? '/'
    if (path === '/data/current.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      if (mode === 'bad-json') { res.end('{not-json'); return }
      if (mode === 'bad-path') {
        res.end(JSON.stringify({ schema_version: 1, sha256: goodSha, snapshot: '/data/snapshots/wrong.json' }))
        return
      }
      if (mode === 'tampered-snap') {
        res.end(JSON.stringify({ schema_version: 1, sha256: goodSha, snapshot: `/data/snapshots/${goodSha}.json` }))
        return
      }
      if (mode === 'expired') {
        res.end(JSON.stringify({ schema_version: 1, sha256: expiredSha, snapshot: `/data/snapshots/${expiredSha}.json`, verified_at: expiredIso }))
        return
      }
      res.end(JSON.stringify({ schema_version: 1, sha256: futureSha, snapshot: `/data/snapshots/${futureSha}.json`, verified_at: futureIso }))
      return
    }
    if (path === `/data/snapshots/${goodSha}.json`) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(Buffer.from('{"schema_version":1,"releases":[{"tampered":true}]}'))
      return
    }
    if (path === `/data/snapshots/${expiredSha}.json`) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(expiredSnap)
      return
    }
    if (path === `/data/snapshots/${futureSha}.json`) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(futureSnap)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  const origin = `http://127.0.0.1:${port}`
  try {
    const layout = await ensureMdhHome(join(root, 'home'))
    const network = await EgressClient.open(layout, {
      releaseAuthority: origin,
      allowLoopback: [`127.0.0.1:${port}`],
      audit: false,
    })

    mode = 'bad-json'
    await assert.rejects(
      fetchPublicSnapshot(network, { purpose: 'update', origin }),
      (err: unknown) => err instanceof PublicIndexError && err.code === 'invalid_response',
    )

    mode = 'bad-path'
    await assert.rejects(
      fetchPublicSnapshot(network, { purpose: 'update', origin }),
      (err: unknown) => err instanceof PublicIndexError && err.code === 'invalid_response',
    )

    mode = 'tampered-snap'
    await assert.rejects(
      fetchPublicSnapshot(network, { purpose: 'update', origin }),
      (err: unknown) => err instanceof PublicIndexError && err.code === 'digest_mismatch',
    )

    mode = 'expired'
    await assert.rejects(
      fetchPublicSnapshot(network, { purpose: 'update', origin, maxAgeMs: 24 * 60 * 60 * 1000 }),
      (err: unknown) => err instanceof PublicIndexError && err.code === 'expired_index',
    )

    mode = 'future'
    await assert.rejects(
      fetchPublicSnapshot(network, { purpose: 'update', origin }),
      (err: unknown) => err instanceof PublicIndexError && err.code === 'future_index',
    )
  } finally {
    server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('mirror 503 falls back to primary while mirror digest mismatch fails closed', async () => {
  const target = (await detectPlatform()).target
  const root = await mkdtemp(join(tmpdir(), 'mqdh-pub-mirror-'))
  const rel = await buildPublicRelease({ root, version: '12.0.0', target })

  let primaryOrigin = ''
  const primary = createServer((req, res) => {
    const path = req.url ?? '/'
    if (path === '/data/current.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(pointerJson)
      return
    }
    if (path === snapPath) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(snapBody)
      return
    }
    if (path === '/releases/mqdh-release.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(rel.manifestText)
      return
    }
    if (path === '/releases/mqdh-release.json.sig') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(rel.sigText)
      return
    }
    if (path === `/releases/${rel.assetName}`) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': rel.archive.byteLength })
      res.end(rel.archive)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>(resolve => primary.listen(0, '127.0.0.1', () => resolve()))
  const primaryPort = (primary.address() as AddressInfo).port
  primaryOrigin = `http://127.0.0.1:${primaryPort}`

  const nowIso = new Date().toISOString()
  const snapBody = Buffer.from(JSON.stringify({
    schema_version: 1,
    generated_at: nowIso,
    releases: [{
      component_id: 'app-harness',
      version: rel.version,
      tag: rel.tag,
      channel: 'stable',
      source_sha: SOURCE,
      release_url: `${primaryOrigin}/releases/tag/${rel.tag}`,
      distribution_state: 'available',
      assets: [
        { name: 'mqdh-release.json', size: Buffer.byteLength(rel.manifestText), sha256: rel.manifestSha256, target: 'source', kind: 'evidence', download_url: `${primaryOrigin}/releases/mqdh-release.json`, platform_status: 'not-applicable' },
        { name: 'mqdh-release.json.sig', size: Buffer.byteLength(rel.sigText), sha256: rel.sigSha256, target: 'source', kind: 'evidence', download_url: `${primaryOrigin}/releases/mqdh-release.json.sig`, platform_status: 'not-applicable' },
        { name: rel.assetName, size: rel.archive.byteLength, sha256: rel.archiveSha256, target, kind: 'archive', download_url: `${primaryOrigin}/releases/${rel.assetName}`, platform_status: 'supported' },
      ],
    }],
  }))
  const snapSha = createHash('sha256').update(snapBody).digest('hex')
  const snapPath = `/data/snapshots/${snapSha}.json`
  const pointerJson = JSON.stringify({ schema_version: 1, revision: 1, sha256: snapSha, snapshot: snapPath, verified_at: nowIso })

  let mirrorMode: '503' | 'corrupt' = '503'
  const mirror = createServer((req, res) => {
    const path = req.url ?? '/'
    if (path === `/releases/${rel.assetName}`) {
      if (mirrorMode === '503') {
        res.writeHead(503)
        res.end('mirror temporarily unavailable')
        return
      }
      const bad = Buffer.alloc(rel.archive.byteLength, 0x58)
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bad.byteLength })
      res.end(bad)
      return
    }
    if (path === '/data/current.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(pointerJson); return }
    if (path === snapPath) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(snapBody); return }
    if (path === '/releases/mqdh-release.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(rel.manifestText); return }
    if (path === '/releases/mqdh-release.json.sig') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(rel.sigText); return }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>(resolve => mirror.listen(0, '127.0.0.1', () => resolve()))
  const mirrorPort = (mirror.address() as AddressInfo).port
  const mirrorOrigin = `http://127.0.0.1:${mirrorPort}`

  try {
    const layout = await ensureMdhHome(join(root, 'home'))
    const network = await EgressClient.open(layout, {
      releaseAuthority: primaryOrigin,
      allowLoopback: [`127.0.0.1:${primaryPort}`, `127.0.0.1:${mirrorPort}`],
      mirrors: { update: mirrorOrigin },
      audit: false,
    })

    // Verify discovery works against the public index.
    const candidate = await discoverAppRelease(network, {
      channel: 'stable',
      publicKeyPem: publicKey,
      publicIndexOrigin: primaryOrigin,
    })
    assert.equal(candidate.version, '12.0.0')

    // 1. Mirror 503 -> falls back cleanly to primary and succeeds.
    mirrorMode = '503'
    const updaterOk = new AppUpdater({
      layout, network, installRoot: join(root, 'install-ok'),
      publicKeyPem: publicKey, publicIndexOrigin: primaryOrigin, checkIntervalMs: 0,
    })
    const installed = await updaterOk.install({ confirm: true, version: '12.0.0' })
    assert.equal(installed.current?.version, '12.0.0')

    // 2. Mirror tampered archive -> digest mismatch fails closed (never falls back).
    mirrorMode = 'corrupt'
    const updaterBad = new AppUpdater({
      layout, network, installRoot: join(root, 'install-bad'),
      publicKeyPem: publicKey, publicIndexOrigin: primaryOrigin, checkIntervalMs: 0,
    })
    await assert.rejects(
      updaterBad.install({ confirm: true, version: '12.0.0' }),
      (error: unknown) => error instanceof UpdateError && error.code === 'update.digest_mismatch',
    )
    assert.equal(await updaterBad.current(), null)
  } finally {
    mirror.close()
    primary.close()
    await rm(root, { recursive: true, force: true })
  }
})
