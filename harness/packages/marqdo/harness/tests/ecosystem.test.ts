/**
 * Ecosystem policy tests that do not require network access: authority fences,
 * empty-state projection, workbench asset safety and same-origin trust.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ensureMdhHome } from '../src/core/home.ts'
import { writeJsonAtomic } from '../src/core/fsx.ts'
import { ENVIRONMENT_SCHEMA, EcosystemError, EcosystemManager } from '../src/ecosystem/manager.ts'
import type { EnvironmentManifest } from '../src/ecosystem/manager.ts'
import { MdhRuntime } from '../src/runtime.ts'
import { EgressClient } from '../src/network/client.ts'
import { downloadAsset, giteeMirrorUrl, ReleaseError } from '../src/ecosystem/sources.ts'
import type { ReleaseCandidate } from '../src/ecosystem/sources.ts'
import { isDirectLoopbackRequest, isLoopbackAuthority, isLoopbackIp, isTrustedAuthority } from '../src/web/trust.ts'
import { APP_HTML, APP_JS, APP_CSS, BRAND_IMAGES } from '../src/web/assets.ts'

test('an empty ecosystem reports no runtime and no tool', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-eco-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const network = await EgressClient.open(layout)
  const manager = new EcosystemManager(layout, network)
  const status = await manager.status()
  assert.equal(status.runtime.installed, false)
  assert.equal(status.std.installed, false)
  assert.deepEqual(status.environments, [])
  assert.deepEqual(status.tools, [])
  assert.equal(await manager.current(), undefined)
  await assert.rejects(manager.rollback(), /no previous environment/)
})

test('downloads outside the trusted authority are refused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-dl-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const network = await EgressClient.open(layout)
  const candidate: ReleaseCandidate = {
    component: 'cli', repo: 'marqdo-cli', tag: 'v1', sourceSha: null,
    assetName: 'x.tar.gz', assetUrl: 'https://evil.invalid/x.tar.gz',
    assetSize: 1, assetSha256: '0'.repeat(64), platform: 'x86_64-unknown-linux-gnu',
    browserUrl: '', prerelease: false, ci: null, dependencies: [],
  }
  await assert.rejects(downloadAsset(candidate, join(root, 'x.tar.gz'), network), ReleaseError)
  assert.equal(
    giteeMirrorUrl('https://github.com/cflmy/marqdo-cli/releases/download/v3.1.0-beta.1/marqdo-3.1.0-beta.1-x86_64-pc-windows-msvc.zip'),
    'https://gitee.com/cflmy/marqdo-cli/releases/download/v3.1.0-beta.1/marqdo-3.1.0-beta.1-x86_64-pc-windows-msvc.zip',
  )
  assert.equal(giteeMirrorUrl('https://github.com/other/marqdo-cli/releases/download/v1/x.zip'), null)
  assert.equal(giteeMirrorUrl('https://evil.invalid/cflmy/marqdo-cli/releases/download/v1/x.zip'), null)
})

test('same-origin trust accepts loopback and explicit authorities only', () => {
  assert.equal(isLoopbackAuthority('127.0.0.1:3080'), true)
  assert.equal(isLoopbackAuthority('localhost:3080'), true)
  assert.equal(isLoopbackAuthority('[::1]:3080'), true)
  assert.equal(isLoopbackAuthority('127.0.0.2'), true)
  assert.equal(isLoopbackAuthority('10.1.2.3:3080'), false)
  assert.equal(isLoopbackAuthority('0.0.0.0:3080'), false)
  assert.equal(isLoopbackAuthority('evil.example'), false)

  assert.equal(isTrustedAuthority('10.1.2.3:3080', ['10.1.2.3'], undefined), true)
  assert.equal(isTrustedAuthority('10.1.2.3:9999', ['10.1.2.3'], undefined), true)
  assert.equal(isTrustedAuthority('10.1.2.3:9999', ['10.1.2.3:3080'], undefined), false)
  assert.equal(isTrustedAuthority('10.1.2.3:3080', [], '10.1.2.3'), true)
  assert.equal(isTrustedAuthority('evil.example', ['10.1.2.3']), false)
})

test('direct loopback auth admits only direct same-origin loopback requests and refuses remote/proxied traffic', () => {
  // Positive cases: direct loopback browser navigation & same-origin WebSocket/API calls.
  assert.equal(isLoopbackIp('127.0.0.1'), true)
  assert.equal(isLoopbackIp('::1'), true)
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true)
  assert.equal(isLoopbackIp('192.168.1.10'), false)
  assert.equal(isLoopbackIp('0.0.0.0'), false)

  assert.equal(isDirectLoopbackRequest({
    headers: { host: '127.0.0.1:3090' },
    socket: { remoteAddress: '127.0.0.1' },
  }, '127.0.0.1', {}), true)

  assert.equal(isDirectLoopbackRequest({
    headers: new Headers({
      host: 'localhost:3090',
      origin: 'http://localhost:3090',
      'sec-fetch-site': 'same-origin',
    }),
    socket: { remoteAddress: '::ffff:127.0.0.1' },
  }, '127.0.0.1', {}), true)

  assert.equal(isDirectLoopbackRequest({
    headers: { host: '[::1]:3090' },
  }, '::1', {}), true)

  // Negative cases: non-loopback listener, non-loopback Host, reverse proxies, cross-site, mismatched Origin, opt-out.
  assert.equal(isDirectLoopbackRequest({
    headers: { host: '127.0.0.1:3090' },
    socket: { remoteAddress: '127.0.0.1' },
  }, '192.168.1.50', {}), false)

  assert.equal(isDirectLoopbackRequest({
    headers: { host: 'app.example.com' },
    socket: { remoteAddress: '127.0.0.1' },
  }, '127.0.0.1', {}), false)

  for (const proxyHeader of ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip']) {
    assert.equal(isDirectLoopbackRequest({
      headers: { host: '127.0.0.1:3090', [proxyHeader]: '203.0.113.5' },
      socket: { remoteAddress: '127.0.0.1' },
    }, '127.0.0.1', {}), false, `expected ${proxyHeader} to block loopback auto-auth`)
  }

  assert.equal(isDirectLoopbackRequest({
    headers: { host: '127.0.0.1:3090' },
    socket: { remoteAddress: '192.168.1.25' },
  }, '127.0.0.1', {}), false)

  assert.equal(isDirectLoopbackRequest({
    headers: { host: '127.0.0.1:3090', 'sec-fetch-site': 'cross-site' },
    socket: { remoteAddress: '127.0.0.1' },
  }, '127.0.0.1', {}), false)

  assert.equal(isDirectLoopbackRequest({
    headers: { host: '127.0.0.1:3090', origin: 'http://evil.example' },
    socket: { remoteAddress: '127.0.0.1' },
  }, '127.0.0.1', {}), false)

  assert.equal(isDirectLoopbackRequest({
    headers: { host: '127.0.0.1:3090', origin: 'null' },
    socket: { remoteAddress: '127.0.0.1' },
  }, '127.0.0.1', {}), false)

  assert.equal(isDirectLoopbackRequest({
    headers: { host: '127.0.0.1:3090' },
    socket: { remoteAddress: '127.0.0.1' },
  }, '127.0.0.1', { MQDH_REQUIRE_LOOPBACK_TOKEN: '1' }), false)
})

test('the workbench loads no external asset and no inline script', () => {
  assert.doesNotMatch(APP_HTML, /https?:\/\//)
  assert.doesNotMatch(APP_HTML, /<script(?![^>]*src=)/)
  assert.doesNotMatch(APP_HTML, /on(click|submit|load)=/i)
  assert.match(APP_HTML, /script type="module" src="\/mqdh\/app\.js"/)
  assert.match(APP_HTML, /src="\/mqdh\/brand-light\.png"/)
  assert.doesNotMatch(APP_CSS, /@import/i)
  const urls = [...APP_CSS.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi)].map(match => match[1] ?? '')
  for (const url of urls) {
    assert.ok(url.startsWith('/mqdh/'), `workbench CSS must only reference same-origin /mqdh/ assets, got: ${url}`)
  }
  assert.ok(urls.includes('/mqdh/brand-dark.png'))
  // Official light/dark Marqdo brand PNG assets must be bundled offline.
  const brandLight = BRAND_IMAGES.get('/mqdh/brand-light.png')
  const brandDark = BRAND_IMAGES.get('/mqdh/brand-dark.png')
  assert.ok(brandLight !== undefined && brandDark !== undefined)
  assert.deepEqual(brandLight.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  assert.deepEqual(brandDark.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  assert.doesNotMatch(APP_JS, /eval\(|new Function|document\.write/)
  assert.match(APP_JS, /textContent/)
  // Knowledge text must never be interpolated as HTML.
  assert.doesNotMatch(APP_JS, /innerHTML\s*=/)
  // Redesigned workbench tabs, environment/maintenance subviews and accessible long-task progress bar.
  assert.match(APP_HTML, /data-tab="overview"/)
  assert.match(APP_HTML, /data-tab="capabilities"/)
  assert.match(APP_HTML, /data-tab="knowledge"/)
  assert.match(APP_HTML, /data-tab="work"/)
  assert.match(APP_HTML, /id="view-environment"/)
  assert.match(APP_HTML, /id="view-maintenance"/)
  assert.match(APP_HTML, /id="env-setup-inline"/)
  assert.doesNotMatch(APP_HTML, /id="overview-alert"/)
  assert.match(APP_HTML, /role="progressbar"/)
  assert.match(APP_JS, /function startAutoSetup/)
  assert.match(APP_JS, /prevStatus === 'running' && state\.status !== 'running'/)
})

test('brand icons across assets and desktop shell are unified from the same official logos', async () => {
  const repoRoot = join(import.meta.dirname, '../../../..')
  const [
    assetLight, assetDark, assetIco, tauriIco, tauriUiLight, tauriUiDark,
    nsisHeader, nsisSidebar, nsisHooks, tauriConfRaw,
  ] = await Promise.all([
    readFile(join(repoRoot, 'packages/marqdo/harness/assets/marqdo-logo-black.png')),
    readFile(join(repoRoot, 'packages/marqdo/harness/assets/marqdo-logo-white.png')),
    readFile(join(repoRoot, 'packages/marqdo/harness/assets/marqdo.ico')),
    readFile(join(repoRoot, 'src-tauri/icons/icon.ico')),
    readFile(join(repoRoot, 'src-tauri/ui/marqdo-logo-black.png')),
    readFile(join(repoRoot, 'src-tauri/ui/marqdo-logo-white.png')),
    readFile(join(repoRoot, 'src-tauri/icons/nsis-header.bmp')),
    readFile(join(repoRoot, 'src-tauri/icons/nsis-sidebar.bmp')),
    readFile(join(repoRoot, 'src-tauri/nsis/hooks.nsh'), 'utf8'),
    readFile(join(repoRoot, 'src-tauri/tauri.conf.json'), 'utf8'),
  ])
  assert.deepEqual(tauriUiLight, assetLight)
  assert.deepEqual(tauriUiDark, assetDark)
  assert.deepEqual(tauriIco, assetIco)
  // Standard Windows multi-size ICO header (reserved=0, type=1, count>=7 with 16..128 DIB + 256 PNG).
  assert.equal(tauriIco.readUInt16LE(0), 0)
  assert.equal(tauriIco.readUInt16LE(2), 1)
  const icoCount = tauriIco.readUInt16LE(4)
  assert.ok(icoCount >= 7)
  // First 6 entries (16..128) must be 32-bit DIBs with exact biSizeImage and non-zero AND mask.
  for (let i = 0; i < 6; i++) {
    const entryOffset = 6 + i * 16
    const bytesInRes = tauriIco.readUInt32LE(entryOffset + 8)
    const imageOffset = tauriIco.readUInt32LE(entryOffset + 12)
    assert.equal(tauriIco.readUInt32LE(imageOffset), 40)
    assert.equal(tauriIco.readUInt16LE(imageOffset + 14), 32)
    assert.ok(tauriIco.readUInt32LE(imageOffset + 20) > 0)
    const w = tauriIco.readUInt8(entryOffset) || 256
    const h = tauriIco.readUInt8(entryOffset + 1) || 256
    const andMask = tauriIco.subarray(imageOffset + 40 + w * h * 4, imageOffset + bytesInRes)
    assert.ok(andMask.some(byte => byte !== 0), `ICO entry ${i} (${w}x${h}) must have a non-zero transparency AND mask`)
  }
  // Branded Windows NSIS wizard BMP artwork (24-bit BMP magic 'BM', exact 150x57 & 164x314).
  assert.equal(nsisHeader.subarray(0, 2).toString('ascii'), 'BM')
  assert.equal(nsisHeader.readInt32LE(18), 150)
  assert.equal(nsisHeader.readInt32LE(22), 57)
  assert.equal(nsisSidebar.subarray(0, 2).toString('ascii'), 'BM')
  assert.equal(nsisSidebar.readInt32LE(18), 164)
  assert.equal(nsisSidebar.readInt32LE(22), 314)
  assert.match(nsisHooks, /NSIS_HOOK_POSTINSTALL/)
  assert.match(nsisHooks, /SHChangeNotify/)
  const tauriConf = JSON.parse(tauriConfRaw) as {
    bundle?: { windows?: { nsis?: Record<string, unknown> } }
  }
  assert.equal(tauriConf.bundle?.windows?.nsis?.headerImage, 'icons/nsis-header.bmp')
  assert.equal(tauriConf.bundle?.windows?.nsis?.sidebarImage, 'icons/nsis-sidebar.bmp')
  assert.equal(tauriConf.bundle?.windows?.nsis?.uninstallerIcon, 'icons/icon.ico')
  assert.equal(tauriConf.bundle?.windows?.nsis?.installerHooks, 'nsis/hooks.nsh')
})

/** Seed one minimal installed environment directory for pinning/cleanup tests. */
async function seedEnvironment(
  environmentsDir: string,
  id: string,
  version: string,
  cliScript = '#!/bin/sh\necho ok\n',
): Promise<EnvironmentManifest> {
  const dir = join(environmentsDir, id)
  await mkdir(join(dir, 'tool-home'), { recursive: true })
  await mkdir(join(dir, 'stdlib'), { recursive: true })
  await writeFile(join(dir, 'marqdo'), cliScript, { mode: 0o755 })
  const manifest: EnvironmentManifest = {
    schema: ENVIRONMENT_SCHEMA,
    schema_version: 1,
    id,
    created_at: new Date().toISOString(),
    component: 'cli',
    tag: `v${version}`,
    version,
    platform: 'x86_64-unknown-linux-gnu',
    source_sha: 'a'.repeat(40),
    asset: { name: `marqdo-${version}.tar.gz`, size: 100, sha256: 'b'.repeat(64) },
    protocols: { analysis: 'marqdo.analysis', observation: 'marqdo.observation' },
    bundle: { version, tree_digest: `sha256:${'c'.repeat(64)}`, aliases_digest: null },
    cli_path: 'marqdo',
    worker_path: null,
    tool_home: 'tool-home',
    previous: null,
    ci: null,
  }
  await writeJsonAtomic(join(dir, 'environment.json'), manifest)
  return manifest
}

test('session environment pinning isolates active tasks from current switches and protects pinned environments during cleanup (E07)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-pin-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const network = await EgressClient.open(layout)
  const manager = new EcosystemManager(layout, network)

  // Boundary: invalid session ids and pinning with no active environment fail loud.
  await assert.rejects(manager.pinSession('../escape'), EcosystemError)
  await assert.rejects(manager.pinSession('   '), EcosystemError)
  await assert.rejects(manager.pinSession('session-1'), /no active environment/)

  const envA = await seedEnvironment(layout.environments, 'cli-3.0.0-aaaaaaaaaaaa', '3.0.0')
  const envB = await seedEnvironment(layout.environments, 'cli-3.0.1-bbbbbbbbbbbb', '3.0.1')
  const envC = await seedEnvironment(layout.environments, 'cli-3.0.2-cccccccccccc', '3.0.2')
  const envOrphan = await seedEnvironment(layout.environments, 'cli-2.9.0-dddddddddddd', '2.9.0')

  await writeJsonAtomic(layout.current, {
    schema: 'marqdo.mqdh.current',
    schema_version: 1,
    environment: envA.id,
    previous: null,
    updated_at: new Date().toISOString(),
  })

  // Pin session-alpha while envA is current.
  const pin = await manager.pinSession('session-alpha')
  assert.equal(pin.environment_id, envA.id)
  assert.equal(pin.version, '3.0.0')

  // Switch current pointer twice (envA -> envB -> envC) so envA is neither current nor previous.
  await writeJsonAtomic(layout.current, {
    schema: 'marqdo.mqdh.current',
    schema_version: 1,
    environment: envC.id,
    previous: envB.id,
    updated_at: new Date().toISOString(),
  })

  // Pinned session keeps resolving to envA; re-pinning without override is idempotent.
  assert.equal((await manager.resolveForSession('session-alpha'))?.id, envA.id)
  assert.equal((await manager.pinSession('session-alpha')).environment_id, envA.id)
  // Unpinned sessions and global callers see envC.
  assert.equal((await manager.resolveForSession('session-beta'))?.id, envC.id)
  assert.equal((await manager.resolveForSession(null))?.id, envC.id)

  // Runtime CLI resolution honours the session pin without falling back to current.
  const runtime = await MdhRuntime.create({ home: layout.home, workspace: join(root, 'ws') })
  const pinnedCli = await runtime.cli('session-alpha')
  const unpinnedCli = await runtime.cli('session-beta')
  assert.equal(pinnedCli?.bin, join(layout.environments, envA.id, 'marqdo'))
  assert.equal(unpinnedCli?.bin, join(layout.environments, envC.id, 'marqdo'))

  // Cleanup protects current (envC), previous (envB), and pinned (envA), removing only envOrphan.
  const firstClean = await manager.cleanup()
  assert.deepEqual(firstClean.removed, [`environments/${envOrphan.id}`])
  assert.deepEqual([...firstClean.kept].sort(), [envA.id, envB.id, envC.id].sort())

  // Releasing the pin allows subsequent cleanup to reclaim envA.
  const released = await manager.releaseSession('session-alpha')
  assert.deepEqual(released, { released: true, environment_id: envA.id })
  assert.deepEqual(await manager.releaseSession('session-alpha'), { released: false, environment_id: null })

  const secondClean = await manager.cleanup()
  assert.deepEqual(secondClean.removed, [`environments/${envA.id}`])
  assert.deepEqual([...secondClean.kept].sort(), [envB.id, envC.id].sort())

  // Boundary: if a pinned environment disappears externally, resolveForSession fails loud.
  await manager.pinSession('session-corrupt', { environmentId: envB.id })
  await rm(join(layout.environments, envB.id), { recursive: true, force: true })
  await assert.rejects(manager.resolveForSession('session-corrupt'), /pinned environment is missing/)
})
