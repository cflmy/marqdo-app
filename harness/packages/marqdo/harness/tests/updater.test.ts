/**
 * Application self-update: manifest signature, compatibility, digest-checked
 * staging, staged smoke, atomic pointer switch, rollback and uninstall. A local
 * HTTP server publishes fake releases through the same Gitea contract; the
 * archive contains a launcher stub, never Marqdo source.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ensureMdhHome } from '../src/core/home.ts'
import { detectPlatform } from '../src/platform/detect.ts'
import { AppUpdater, UpdateError } from '../src/distribution/updater.ts'
import { EgressClient } from '../src/network/client.ts'
import { assetNameFor, signAppReleaseManifest } from '../src/release/manifest.ts'
import type { AppReleaseManifest } from '../src/release/manifest.ts'

const keys = generateKeyPairSync('ed25519')
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const SOURCE = 'd'.repeat(40)

/** Build one fake application archive and its manifest. */
async function buildRelease(input: {
  root: string
  version: string
  target: string
  corruptDigest?: boolean
}): Promise<{ archive: string; manifest: string; signature: string; size: number; sha256: string }> {
  const name = `marqdo-harness-${input.version}-${input.target}`
  const tree = join(input.root, `tree-${input.version}`)
  const directory = join(tree, name)
  await mkdir(join(directory, 'scripts'), { recursive: true })
  await mkdir(join(directory, 'apps', 'cli', 'lib'), { recursive: true })
  await mkdir(join(directory, 'packages', 'marqdo', 'harness'), { recursive: true })
  await writeFile(join(directory, 'scripts', 'mqdh.mjs'), `console.log('mqdh ${input.version}')\n`)
  await writeFile(join(directory, 'apps', 'cli', 'lib', 'bin.js'), 'console.log("stub")\n')
  await writeFile(join(directory, 'packages', 'marqdo', 'harness', 'package.json'), JSON.stringify({ name: '@marqdo/mqdh-harness', version: input.version }))
  await writeFile(join(directory, 'SOURCE_SHA'), `${SOURCE}\n`)
  const archive = join(input.root, `${name}.tar.gz`)
  execFileSync('tar', ['-czf', archive, '-C', tree, name])
  const bytes = await readFile(archive)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const manifestPayload: Omit<AppReleaseManifest, 'signature'> = {
    schema: 'marqdo.mqdh.release',
    schema_version: 1,
    app: {
      name: 'marqdo-harness', command: 'mqdh', version: input.version,
      source_sha: SOURCE, dsh_upstream_sha: 'e'.repeat(40), node: 'v24.22.3',
    },
    platform: { target: input.target, os: 'linux', arch: 'x64', min_glibc: null, minimum_os: null },
    channel: 'stable',
    asset: {
      name: assetNameFor(input.version, input.target),
      size: bytes.byteLength,
      sha256: input.corruptDigest === true ? '0'.repeat(64) : sha256,
      target: input.target,
    },
    compatibility: { cli: '>=3.0.0 <4.0.0', bundle: '>=0.1.0', protocols: { analysis: 3, observation: 1 }, node: '>=24.0.0' },
    known_limits: ['test archive only'],
    published_at: '2026-11-28T00:00:00Z',
  }
  const signed = signAppReleaseManifest(manifestPayload, privateKey, publicKey)
  const manifest = JSON.stringify(signed, null, 2)
  await writeFile(join(directory, 'mqdh-release.json'), manifest)
  const signature = JSON.stringify({ algorithm: 'ed25519', key_id: signed.signature?.key_id, value: signed.signature?.value })
  return { archive, manifest, signature, size: bytes.byteLength, sha256 }
}

/** Start a Gitea-compatible fake publishing server. */
async function startReleaseServer(releases: readonly {
  tag: string
  archive: string
  manifest: string
  signature: string
  size: number
  body?: string
}[]): Promise<{ server: Server; authority: string; stop: () => void }> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? ''
    if (url.startsWith('/api/v1/repos/cflmy/marqdo-app-harness/releases')) {
      const authority = `http://127.0.0.1:${(server.address() as { port: number }).port}`
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(releases.map(release => ({
        tag_name: release.tag,
        prerelease: false,
        draft: false,
        target_commitish: null,
        body: release.body ?? null,
        assets: [
          { name: 'mqdh-release.json', size: Buffer.byteLength(release.manifest), browser_download_url: `${authority}/assets/${release.tag}/mqdh-release.json` },
          { name: 'mqdh-release.json.sig', size: Buffer.byteLength(release.signature), browser_download_url: `${authority}/assets/${release.tag}/mqdh-release.json.sig` },
          { name: release.archive.split('/').at(-1), size: release.size, browser_download_url: `${authority}/assets/${release.tag}/archive.tar.gz` },
        ],
      }))))
      return
    }
    const match = /^\/assets\/([^/]+)\/(.+)$/.exec(url)
    if (match !== null) {
      const release = releases.find(candidate => candidate.tag === match[1])
      if (release === undefined) { res.statusCode = 404; res.end(); return }
      if (match[2] === 'mqdh-release.json') { res.end(release.manifest); return }
      if (match[2] === 'mqdh-release.json.sig') { res.end(release.signature); return }
      if (match[2] === 'archive.tar.gz') { res.end(await readFile(release.archive)); return }
    }
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return {
    server,
    authority: `http://127.0.0.1:${address.port}`,
    stop: () => { server.closeAllConnections(); server.close() },
  }
}

/** Build an updater over one temporary home. */
async function makeUpdater(authority: string): Promise<{
  updater: AppUpdater
  layout: Awaited<ReturnType<typeof ensureMdhHome>>
  installRoot: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-update-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const installRoot = join(root, 'install')
  const host = authority.replace(/^http:\/\//, '')
  const network = await EgressClient.open(layout, {
    releaseAuthority: authority,
    allowLoopback: [host],
    audit: false,
  })
  const updater = new AppUpdater({ layout, network, installRoot, publicKeyPem: publicKey, checkIntervalMs: 0 })
  return { updater, layout, installRoot }
}

test('checks, verifies, activates and rolls back a signed application release', async () => {
  const productVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version as string
  const nextMajor = Number(productVersion.split('.')[0]) + 1
  const previousVersion = `${nextMajor}.0.0`
  const nextVersion = `${nextMajor + 1}.0.0`
  const target = (await detectPlatform()).target
  const root = await mkdtemp(join(tmpdir(), 'mqdh-release-build-'))
  const v2 = await buildRelease({ root, version: previousVersion, target })
  const v3 = await buildRelease({ root, version: nextVersion, target })
  const server = await startReleaseServer([
    { tag: `mqdh-v${previousVersion}`, archive: v2.archive, manifest: v2.manifest, signature: v2.signature, size: v2.size },
    { tag: `mqdh-v${nextVersion}`, archive: v3.archive, manifest: v3.manifest, signature: v3.signature, size: v3.size, body: '修复启动问题并更新默认 Bundle。' },
  ])
  const { updater, installRoot } = await makeUpdater(server.authority)
  try {
    const checked = await updater.check({ force: true })
    assert.equal(checked.latest?.version, nextVersion)
    assert.equal(checked.latest?.signature, 'verified')
    assert.equal(checked.latest?.notes, '修复启动问题并更新默认 Bundle。')
    assert.ok(checked.latest?.release_url.endsWith(`/releases/tag/mqdh-v${nextVersion}`))
    assert.equal(checked.update_available, true)
    assert.equal(checked.current?.version, productVersion)

    const installed = await updater.install({ confirm: true, version: previousVersion })
    assert.equal(installed.current?.version, previousVersion)
    const pointer = await updater.current()
    assert.equal(pointer?.version, previousVersion)
    assert.equal(pointer?.source_sha, SOURCE)
    assert.equal(pointer?.previous, null)
    assert.equal(await readFile(join(installRoot, 'versions', pointer?.install_id ?? 'missing', 'SOURCE_SHA'), 'utf8'), `${SOURCE}\n`)

    const second = await updater.install({ confirm: true, version: nextVersion })
    assert.equal(second.current?.version, nextVersion)
    assert.equal((await updater.current())?.previous_version, previousVersion)

    const rolled = await updater.rollback({ confirm: true })
    assert.equal(rolled.version, previousVersion)
    assert.equal((await updater.current())?.previous_version, nextVersion)
    await assert.rejects(updater.rollback({ confirm: false }), UpdateError)
    await assert.rejects(updater.install({ confirm: false }), UpdateError)
  } finally {
    server.stop()
  }
})

test('a tampered archive digest fails closed and leaves the pointer untouched', async () => {
  const target = (await detectPlatform()).target
  const root = await mkdtemp(join(tmpdir(), 'mqdh-release-bad-'))
  const good = await buildRelease({ root, version: '0.2.0', target })
  const bad = await buildRelease({ root, version: '0.4.0', target, corruptDigest: true })
  const server = await startReleaseServer([
    { tag: 'mqdh-v0.2.0', archive: good.archive, manifest: good.manifest, signature: good.signature, size: good.size },
    { tag: 'mqdh-v0.4.0', archive: bad.archive, manifest: bad.manifest, signature: bad.signature, size: bad.size },
  ])
  const { updater } = await makeUpdater(server.authority)
  try {
    await updater.install({ confirm: true, version: '0.2.0' })
    const before = await updater.current()
    await assert.rejects(
      updater.install({ confirm: true, version: '0.4.0' }),
      (error: unknown) => error instanceof UpdateError && (error.code === 'update.digest_mismatch' || error.code === 'update.failed'),
    )
    assert.equal((await updater.current())?.install_id, before?.install_id)
    const state = await updater.state()
    assert.equal(state.current?.version, '0.2.0')
  } finally {
    server.stop()
  }
})

test('an incompatible platform is rejected before any download', async () => {
  const target = (await detectPlatform()).target
  const root = await mkdtemp(join(tmpdir(), 'mqdh-release-incompat-'))
  const release = await buildRelease({ root, version: '0.2.0', target })
  const parsed = JSON.parse(release.manifest) as AppReleaseManifest
  const { signature: _signature, ...unsigned } = parsed
  const resign = signAppReleaseManifest(
    { ...unsigned, platform: { ...unsigned.platform, min_glibc: '99.0.0' } },
    privateKey,
    publicKey,
  )
  const incompatible = JSON.stringify(resign)
  const incompatibleSignature = JSON.stringify({
    algorithm: 'ed25519',
    key_id: resign.signature?.key_id,
    value: resign.signature?.value,
  })
  const server = await startReleaseServer([
    { tag: 'mqdh-v0.2.0', archive: release.archive, manifest: incompatible, signature: incompatibleSignature, size: release.size },
  ])
  const { updater } = await makeUpdater(server.authority)
  try {
    const state = await updater.check({ force: true })
    assert.equal(state.update_available, false)
    assert.equal(state.last_error?.code, 'update.incompatible', state.last_error?.message)
    await assert.rejects(updater.install({ confirm: true }), UpdateError)
  } finally {
    server.stop()
  }
})
