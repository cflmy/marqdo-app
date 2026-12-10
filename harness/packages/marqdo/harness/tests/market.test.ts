/**
 * Market discovery, capability lifecycle and project-import gate tests.
 *
 * These use a real local directory source and real `.tar.gz` archives. No
 * network is required; Gitea discovery is exercised separately over HTTP in the
 * evidence run.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign as signCrypto } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

import { chmod } from 'node:fs/promises'
import { ensureMdhHome } from '../src/core/home.ts'
import { digestFile, writeJsonAtomic } from '../src/core/fsx.ts'
import { EgressClient } from '../src/network/client.ts'
import { defaultMarketConfig, parseMarketConfig } from '../src/market/config.ts'
import type { MarketSourceConfig } from '../src/market/config.ts'
import { verifyMarketSignature } from '../src/market/contract.ts'
import { selectAsset } from '../src/market/discovery.ts'
import { MarketIndexService } from '../src/market/index.ts'
import { CapabilityStore } from '../src/market/capabilities.ts'
import type { MarqdoCli } from '../src/execution/cli.ts'
import { EvidenceStore } from '../src/execution/evidence.ts'
import { MARKET_ERROR, MarketError } from '../src/market/errors.ts'
import { APP_JS, APP_HTML } from '../src/web/assets.ts'

interface Fixture {
  readonly home: string
  readonly workspace: string
  readonly source: string
  readonly network: EgressClient
  readonly market: MarketIndexService
  readonly capabilities: CapabilityStore
  readonly sourceConfig: MarketSourceConfig
}

/** Create one archive from a directory using the platform tar. */
async function archiveOf(directory: string, archive: string, symlinks: string[] = []): Promise<void> {
  for (const name of symlinks) {
    await symlink('/etc/passwd', join(directory, name))
  }
  execFileSync('tar', ['-czf', archive, '-C', directory, ...readdirSync(directory)], { stdio: 'pipe' })
}

/** Build one directory-market fixture with a single ext entry. */
async function fixture(options: { build?: boolean; version?: string; symlink?: boolean } = {}): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-market-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  const source = join(root, 'source')
  await mkdir(source, { recursive: true })
  const packageDir = join(root, 'package')
  await mkdir(join(packageDir, 'adapter'), { recursive: true })
  await writeFile(join(packageDir, 'adapter', 'plugin.yaml'), 'name: demo\n')
  await writeFile(join(packageDir, 'index.mq.md'), '## @exec main\n\n`return 1`\n')
  const version = options.version ?? '0.1.0'
  const archiveName = `demo-${version}.tar.gz`
  await archiveOf(packageDir, join(source, archiveName), options.symlink === true ? ['link.txt'] : [])
  const entry: Record<string, unknown> = {
    kind: 'ext',
    id: 'demo',
    name: 'Demo extension',
    summary: 'A fixture extension',
    version,
    asset: { name: archiveName, path: archiveName },
    manifest: {
      mechanisms: ['plugin'],
      capabilities: ['demo.run'],
      permissions: ['read:demo'],
      effects: ['filesystem.read'],
      ...(options.build === true
        ? { build: { required: true, command: ['/bin/sh', '-c', 'printf built > built.txt'] } }
        : {}),
    },
  }
  const indexPath = join(source, 'index.json')
  const writeIndex = async (entries: unknown[]): Promise<void> => {
    await writeJsonAtomic(indexPath, {
      schema: 'marqdo.mqdh.market.directory',
      schema_version: 1,
      entries,
    })
  }
  await writeIndex([entry])
  const sourceConfig: MarketSourceConfig = {
    id: 'local', kind: 'directory', label: 'Local', base: null,
    owners: [], topics: [], repositories: [], path: source, default_kind: null,
  }
  await writeJsonAtomic(join(layout.config, 'market.json'), {
    schema: 'marqdo.mqdh.market', schema_version: 1,
    sources: [{ id: 'local', kind: 'directory', label: 'Local', path: source }],
    cache_ttl_ms: 300000,
    offline: false,
  })
  const network = await EgressClient.open(layout, { audit: false })
  const market = new MarketIndexService(layout, network)
  const capabilities = new CapabilityStore({
    layout,
    network,
    market,
    cli: async () => undefined,
    toolHome: async () => undefined,
    workspace: () => workspace,
  })
  return { home: layout.home, workspace, source, network, market, capabilities, sourceConfig }
}

/** Write one directory index entry with an explicit payload version. */
async function rewriteEntry(f: Fixture, entry: Record<string, unknown>): Promise<void> {
  await writeJsonAtomic(join(f.source, 'index.json'), {
    schema: 'marqdo.mqdh.market.directory',
    schema_version: 1,
    entries: [entry],
  })
}

/** Remove a fixture root. */
async function cleanup(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true })
}

test('default market configuration uses public GitHub and Gitee, never the internal Gitea', () => {
  const config = defaultMarketConfig('https://git.cflmy.cn')
  assert.equal(config.sources.length, 2)
  assert.equal(config.sources[0]?.id, 'github')
  assert.equal(config.sources[0]?.kind, 'github')
  assert.equal(config.sources[0]?.base, 'https://api.github.com')
  assert.deepEqual(config.sources[0]?.topics, ['marqdo-ext', 'marqdo-tool'])
  assert.equal(config.sources[0]?.owners[0], 'cflmy')
  assert.equal(config.sources[1]?.id, 'gitee')
  assert.equal(config.sources[1]?.kind, 'gitee')
  assert.equal(config.sources[1]?.base, 'https://gitee.com/api/v5')
  assert.ok(config.sources.every(source => source.base !== 'https://git.cflmy.cn'))
})

test('market configuration rejects duplicates, unknown keys and relative directories', () => {
  assert.throws(() => parseMarketConfig({
    schema: 'marqdo.mqdh.market', schema_version: 1,
    sources: [
      { id: 'local', kind: 'directory', path: '/tmp/a' },
      { id: 'local', kind: 'directory', path: '/tmp/b' },
    ],
    cache_ttl_ms: 300000,
    offline: false,
  }), (error: unknown) => error instanceof MarketError && error.code === MARKET_ERROR.sourceDuplicate)
  assert.throws(() => parseMarketConfig({
    schema: 'marqdo.mqdh.market', schema_version: 1,
    sources: [{ id: 'local', kind: 'directory', path: 'relative' }],
    cache_ttl_ms: 300000,
    offline: false,
    extra: true,
  }), (error: unknown) => error instanceof MarketError && error.code === MARKET_ERROR.configInvalid)
})

test('directory discovery, caching and new/changed/stale transitions are explicit', async () => {
  const f = await fixture()
  try {
    const first = await f.market.refresh({ force: true })
    assert.equal(first.entries.length, 1)
    assert.equal(first.entries[0]?.change, 'new')
    assert.equal(first.sources[0]?.status, 'ok')
    assert.match(first.config_digest, /^sha256:[0-9a-f]{64}$/)
    const cached = await f.market.refresh()
    assert.equal(cached.generated_at, first.generated_at)
    const changed = await f.market.refresh({ force: true })
    assert.equal(changed.entries[0]?.change, 'unchanged')
    assert.equal((await f.market.events()).length, 1)

    const archive = 'demo-0.2.0.tar.gz'
    await archiveOf(join(f.home, '..', 'package'), join(f.source, archive))
    await rewriteEntry(f, {
      kind: 'ext', id: 'demo', name: 'Demo extension', summary: 'changed', version: '0.2.0',
      asset: { name: archive, path: archive },
      manifest: { capabilities: ['demo.run'] },
    })
    const updated = await f.market.refresh({ force: true })
    assert.equal(updated.entries[0]?.version, '0.2.0')
    assert.equal(updated.entries[0]?.change, 'changed')

    await writeJsonAtomic(join(f.source, 'index.json'), {
      schema: 'marqdo.mqdh.market.directory', schema_version: 1, entries: [],
    })
    const removed = await f.market.refresh({ force: true })
    assert.equal(removed.entries[0]?.change, 'stale')
    assert.equal(removed.entries[0]?.availability, 'stale')
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('installed capability is invisible until the user enables a scope', async () => {
  const f = await fixture()
  try {
    const index = await f.market.refresh({ force: true })
    const key = index.entries[0]?.key
    assert.ok(key)
    const installed = await f.capabilities.install(key)
    assert.equal(installed.requires_build, false)
    assert.equal(installed.capability.ready, true)
    assert.equal(installed.capability.enabled.length, 0)
    assert.deepEqual(await f.capabilities.visible(null), [])

    await f.capabilities.enable(key, { kind: 'global' })
    const visible = await f.capabilities.visible(null)
    assert.equal(visible.length, 1)
    assert.equal(visible[0]?.id, 'demo')
    assert.deepEqual(visible[0]?.permissions, ['read:demo'])

    await f.capabilities.disable(key, { kind: 'global' })
    assert.deepEqual(await f.capabilities.visible(null), [])

    await writeFile(join(f.workspace, 'marqdo.yaml'), 'project:\n  name: demo\n  version: 0.1.0\n')
    await assert.rejects(f.capabilities.importToProject(key), (error: unknown) => (
      error instanceof MarketError && error.code === MARKET_ERROR.runtimeNotInstalled
    ))
    const removed = await f.capabilities.uninstall(key)
    assert.deepEqual(removed.removed_versions, ['0.1.0'])
    assert.deepEqual(await f.capabilities.capabilities(), [])
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('project import is refused before install with extension.not_installed', async () => {
  const f = await fixture()
  try {
    await assert.rejects(f.capabilities.importToProject('local:ext:demo'), (error: unknown) => (
      error instanceof MarketError && error.code === MARKET_ERROR.capabilityNotInstalled
    ))
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('uninstall refuses a literal project reference unless forced', async () => {
  const f = await fixture()
  try {
    const index = await f.market.refresh({ force: true })
    const key = index.entries[0]?.key
    assert.ok(key)
    const installed = await f.capabilities.install(key)
    const path = installed.capability.active_path
    assert.ok(path)
    await writeFile(join(f.workspace, 'marqdo.yaml'), `dependencies:\n  demo:\n    path: ${path}\n`)
    await assert.rejects(f.capabilities.uninstall(key), (error: unknown) => (
      error instanceof MarketError && error.code === MARKET_ERROR.capabilityProjectReferenced
    ))
    const forced = await f.capabilities.uninstall(key, { force: true })
    assert.deepEqual(forced.references, ['marqdo.yaml'])
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('build-required entries stay inactive until build consent is supplied', async () => {
  const f = await fixture({ build: true })
  try {
    const index = await f.market.refresh({ force: true })
    const key = index.entries[0]?.key
    assert.ok(key)
    const installed = await f.capabilities.install(key)
    assert.equal(installed.requires_build, true)
    assert.equal(installed.capability.active_version, null)
    await assert.rejects(f.capabilities.enable(key, { kind: 'global' }), (error: unknown) => (
      error instanceof MarketError && error.code === MARKET_ERROR.capabilityVersionUnknown
    ))
    const built = await f.capabilities.install(key, { allowBuild: true })
    assert.equal(built.already_installed, true)
    assert.equal(built.requires_build, false)
    assert.equal(built.capability.active_version, '0.1.0')
    assert.equal(built.capability.ready, true)
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('unsafe archive entries are rejected before activation', async () => {
  const f = await fixture({ symlink: true })
  try {
    const index = await f.market.refresh({ force: true })
    const key = index.entries[0]?.key
    assert.ok(key)
    await assert.rejects(f.capabilities.install(key), (error: unknown) => (
      error instanceof Error && /link entries|symbolic/i.test(error.message)
    ))
    assert.deepEqual(await f.capabilities.capabilities(), [])
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('two sources with the same entry id keep distinct identities', async () => {
  const f = await fixture()
  try {
    const second = join(f.source, '..', 'source2')
    await mkdir(second, { recursive: true })
    await writeFile(join(second, 'one.txt'), 'x')
    const archive = join(f.home, '..', 'demo-other.tar.gz')
    await archiveOf(second, archive)
    await copyFile(archive, join(second, 'demo-0.1.0.tar.gz'))
    await writeJsonAtomic(join(second, 'index.json'), {
      schema: 'marqdo.mqdh.market.directory', schema_version: 1,
      entries: [{ kind: 'ext', id: 'demo', name: 'Other demo', version: '0.1.0', asset: { name: 'demo-0.1.0.tar.gz', path: 'demo-0.1.0.tar.gz' } }],
    })
    await writeJsonAtomic(join(f.home, 'config', 'market.json'), {
      schema: 'marqdo.mqdh.market', schema_version: 1,
      sources: [
        { id: 'local', kind: 'directory', path: f.source },
        { id: 'other', kind: 'directory', path: second },
      ],
      cache_ttl_ms: 300000, offline: false,
    })
    const index = await f.market.refresh({ force: true })
    assert.equal(index.entries.length, 2)
    const keys = index.entries.map(entry => entry.key).sort()
    assert.deepEqual(keys, ['local:ext:demo', 'other:ext:demo'])
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('project import materializes a project-local copy and delegates add to the CLI', async () => {
  const f = await fixture()
  try {
    const index = await f.market.refresh({ force: true })
    const key = index.entries[0]?.key
    assert.ok(key)
    await f.capabilities.install(key)
    const fake = join(f.home, 'fake-marqdo')
    await writeFile(fake, '#!/bin/sh\nprintf \'{"command":"add","success":true,"manifest":"%s/marqdo.yaml"}\\n\' "$PWD"\n')
    await chmod(fake, 0o755)
    const store = new CapabilityStore({
      layout: (await import('../src/core/home.ts')).layoutOf(f.home),
      network: f.network,
      market: f.market,
      cli: async () => ({ bin: fake }) as MarqdoCli,
      toolHome: async () => undefined,
      workspace: () => f.workspace,
    })
    await writeFile(join(f.workspace, 'marqdo.yaml'), 'project:\n  name: demo\n  version: 0.1.0\n')
    const imported = await store.importToProject(key, { alias: 'demo' })
    assert.equal(imported.path, 'marqdo-vendor/demo')
    assert.equal(imported.next, 'marqdo lock')
    assert.match(await readFile(join(f.workspace, 'marqdo-vendor', 'demo', 'index.mq.md'), 'utf8'), /return 1/)
    assert.match(await readFile(join(f.workspace, 'marqdo.yaml'), 'utf8'), /demo/)
    const view = await store.capability(key)
    assert.equal(view?.imports.length, 1)
    assert.equal(view?.imports[0]?.project_path, 'marqdo-vendor/demo')
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('run evidence binds the project lock digest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-evidence-'))
  try {
    const workspace = join(root, 'workspace')
    const runs = join(root, 'runs')
    await mkdir(workspace, { recursive: true })
    await writeFile(join(workspace, 'index.mq.md'), '## @exec main\n\n`return 1`\n')
    await writeFile(join(workspace, 'marqdo.lock'), 'lock_version: 4\n')
    const documentDigest = await digestFile(join(workspace, 'index.mq.md'))
    const lockDigest = await digestFile(join(workspace, 'marqdo.lock'))
    const store = new EvidenceStore(runs)
    await store.save({
      schema: 'marqdo.mqdh.run-evidence', schema_version: 1,
      run_id: 'run-lock-test', created_at: new Date().toISOString(), workspace,
      document: 'index.mq.md', document_digest: documentDigest, analysis_digest: documentDigest,
      environment_id: null,
      cli: { path: '/bin/true', version: null, source_sha: null },
      bundle_digest: null, lock_digest: lockDigest,
      action: 'run', function_name: null, arguments: [], mode: 'pure', grants: {},
      status: 'completed', terminal_kind: 'completed',
      result: { value: null, error: null, value_render: null },
      observation: { event_count: 1, violations: [], stored: true },
      result_artifact: null,
    }, '')
    assert.equal((await store.read('run-lock-test', workspace))?.freshness, 'fresh')
    await writeFile(join(workspace, 'marqdo.lock'), 'lock_version: 4\npackages: []\n')
    const stale = await store.read('run-lock-test', workspace)
    assert.equal(stale?.freshness, 'stale')
    assert.match(stale?.freshness_detail ?? '', /project lock changed/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the workbench JavaScript parses and contains no inline HTML writes', () => {
  assert.match(APP_HTML, /id="market"/)
  assert.match(APP_HTML, /id="market-refresh"/)
  assert.doesNotMatch(APP_JS, /innerHTML\s*=/)
  const script = new vm.Script(APP_JS)
  assert.ok(script)
})

test('installed payload retains the archive digest and byte size', async () => {
  const f = await fixture()
  try {
    const index = await f.market.refresh({ force: true })
    const key = index.entries[0]?.key
    assert.ok(key)
    const installed = await f.capabilities.install(key)
    const stat = await readFile(join(f.source, 'demo-0.1.0.tar.gz'))
    assert.equal(installed.version.sha256.length, 64)
    assert.equal(installed.version.size, stat.byteLength)
    assert.match(installed.version.path, /^local-ext-demo\/0\.1\.0-[0-9a-f]{12}$/)
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('Ed25519 market signatures verify cleanly, fail closed when tampered, and never gate unsigned entries (M5)', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const f = await fixture()
  try {
    const archivePath = join(f.source, 'demo-0.1.0.tar.gz')
    const digest = (await digestFile(archivePath)).replace(/^sha256:/, '')
    const sigValue = signCrypto(null, Buffer.from(`sha256:${digest}`, 'utf8'), privateKey).toString('base64')

    // 1. Valid Ed25519 signature with supplied public key -> verified.
    const baseEntry = {
      kind: 'ext',
      id: 'demo',
      name: 'Demo Ext',
      summary: 'Signed demo',
      version: '0.1.0',
      asset: { name: 'demo-0.1.0.tar.gz', path: 'demo-0.1.0.tar.gz' },
    }
    await rewriteEntry(f, {
      ...baseEntry,
      signature: { algorithm: 'ed25519', key_id: 'key-1', value: sigValue },
    })
    await f.market.refresh({ force: true })
    const verified = await f.capabilities.install('local:ext:demo', { publicKeyPem: pubPem })
    assert.equal(verified.version.signature.status, 'verified')

    // 2. Tampered signature with supplied public key -> fails closed with market.signature_invalid.
    const f2 = await fixture()
    try {
      await rewriteEntry(f2, {
        ...baseEntry,
        signature: { algorithm: 'ed25519', key_id: 'key-1', value: Buffer.from('bad-sig').toString('base64') },
      })
      await f2.market.refresh({ force: true })
      await assert.rejects(
        f2.capabilities.install('local:ext:demo', { publicKeyPem: pubPem }),
        (error: unknown) => error instanceof MarketError && error.code === MARKET_ERROR.signatureInvalid,
      )
      // Same signed entry without a verification key remains `present` and is not centrally blocked.
      const unverifiedPresent = verifyMarketSignature(digest, {
        status: 'present', algorithm: 'ed25519', key_id: 'key-1', value: sigValue,
      })
      assert.equal(unverifiedPresent.status, 'present')
    } finally {
      await cleanup(join(f2.home, '..'))
    }
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('cross-platform asset selection prefers Windows zip and POSIX tar.gz and installs zip archives safely (M5)', async () => {
  const assets = [
    { name: 'ext-0.1.0-x86_64-unknown-linux-gnu.tar.gz', size: 10, url: 'https://example.invalid/linux.tar.gz' },
    { name: 'ext-0.1.0-aarch64-apple-darwin.tar.gz', size: 10, url: 'https://example.invalid/macos.tar.gz' },
    { name: 'ext-0.1.0-x86_64-pc-windows-msvc.zip', size: 10, url: 'https://example.invalid/win.zip' },
  ]
  assert.equal(selectAsset({ assets }, 'x86_64-pc-windows-msvc')?.name, 'ext-0.1.0-x86_64-pc-windows-msvc.zip')
  assert.equal(selectAsset({ assets }, 'aarch64-apple-darwin')?.name, 'ext-0.1.0-aarch64-apple-darwin.tar.gz')
  assert.equal(selectAsset({ assets }, 'x86_64-unknown-linux-gnu')?.name, 'ext-0.1.0-x86_64-unknown-linux-gnu.tar.gz')

  const root = await mkdtemp(join(tmpdir(), 'mqdh-market-zip-'))
  try {
    const home = join(root, 'home')
    const workspace = join(root, 'workspace')
    const source = join(root, 'source')
    const payload = join(root, 'payload')
    await mkdir(workspace, { recursive: true })
    await mkdir(source, { recursive: true })
    await mkdir(join(payload, 'demo-win'), { recursive: true })
    await writeFile(join(payload, 'demo-win', 'index.mq.md'), '# @knowledge Win\n\n## @exec ping\n\n`return 1`\n')
    const zipPath = join(source, 'demo-0.1.0-x86_64-pc-windows-msvc.zip')
    execFileSync('python3', ['-m', 'zipfile', '-c', zipPath, join(payload, 'demo-win')], { stdio: 'pipe' })
    const sha256 = (await digestFile(zipPath)).replace(/^sha256:/, '')
    await writeJsonAtomic(join(source, 'index.json'), {
      schema: 'marqdo.mqdh.market.directory',
      schema_version: 1,
      entries: [{
        kind: 'ext',
        id: 'demo-win',
        name: 'Demo Windows ZIP',
        version: '0.1.0',
        asset: { name: 'demo-0.1.0-x86_64-pc-windows-msvc.zip', path: 'demo-0.1.0-x86_64-pc-windows-msvc.zip', sha256 },
      }],
    })
    const layout = await ensureMdhHome(home)
    const network = await EgressClient.open(layout)
    const market = new MarketIndexService(layout, network)
    await market.saveConfig({
      schema: 'marqdo.mqdh.market',
      schema_version: 1,
      cache_ttl_ms: 60_000,
      offline: false,
      sources: [{
        id: 'win-dir', kind: 'directory', label: 'Win Dir',
        base: null, path: source, owners: [], topics: [], repositories: [], default_kind: 'ext',
      }],
    })
    await market.refresh({ force: true })
    const capabilities = new CapabilityStore({
      layout, network, market,
      cli: async () => undefined, toolHome: async () => undefined, workspace: () => workspace,
    })
    const installed = await capabilities.install('win-dir:ext:demo-win')
    assert.equal(installed.activated, true)
    assert.ok(installed.capability.active_path !== null)
    const extracted = await readFile(join(installed.capability.active_path, 'index.mq.md'), 'utf8')
    assert.match(extracted, /@knowledge Win/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('real build-required extension builds on explicit consent and rolls back cleanly on build failure (M5)', async () => {
  const f = await fixture()
  try {
    const baseEntry = {
      kind: 'ext',
      id: 'demo',
      name: 'Demo Build Ext',
      summary: 'Build demo',
      version: '0.1.0',
      asset: { name: 'demo-0.1.0.tar.gz', path: 'demo-0.1.0.tar.gz' },
    }
    await rewriteEntry(f, {
      ...baseEntry,
      manifest: {
        build: {
          required: true,
          command: [process.execPath, '-e', "require('node:fs').writeFileSync('built.marker', 'ok')"],
          instructions: 'Run node build step',
        },
      },
    })
    await f.market.refresh({ force: true })
    const built = await f.capabilities.install('local:ext:demo', { allowBuild: true })
    assert.equal(built.activated, true)
    assert.equal(built.version.build_executed, true)
    assert.ok(built.capability.active_path !== null)
    assert.equal(await readFile(join(built.capability.active_path, 'built.marker'), 'utf8'), 'ok')

    // Failing build aborts staging and leaves capability uninstalled.
    const fFail = await fixture()
    try {
      await rewriteEntry(fFail, {
        ...baseEntry,
        manifest: {
          build: {
            required: true,
            command: [process.execPath, '-e', 'process.exit(7)'],
            instructions: 'Failing build step',
          },
        },
      })
      await fFail.market.refresh({ force: true })
      await assert.rejects(
        fFail.capabilities.install('local:ext:demo', { allowBuild: true }),
        (error: unknown) => error instanceof MarketError && error.code === MARKET_ERROR.buildFailed,
      )
      assert.deepEqual(await fFail.capabilities.capabilities(), [])
    } finally {
      await cleanup(join(fFail.home, '..'))
    }
  } finally {
    await cleanup(join(f.home, '..'))
  }
})

test('remote Gitea market refresh works through a configured egress mirror (M5)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-market-mirror-'))
  const payload = join(root, 'payload')
  await mkdir(join(payload, 'demo'), { recursive: true })
  await writeFile(join(payload, 'demo', 'index.mq.md'), '# @knowledge Mirrored\n')
  const archivePath = join(root, 'demo-0.1.0-noarch.tar.gz')
  await archiveOf(payload, archivePath)
  const archiveBytes = await readFile(archivePath)
  const sha256 = (await digestFile(archivePath)).replace(/^sha256:/, '')

  let mirrorHits = 0
  const mirror = createServer((req, res) => {
    mirrorHits++
    const path = req.url ?? '/'
    if (path.startsWith('/api/v1/repos/search')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{
          full_name: 'cflmy/marqdo-ext-mirror',
          name: 'marqdo-ext-mirror',
          owner: { login: 'cflmy' },
          topics: ['marqdo-ext'],
          archived: false,
          empty: false,
          description: 'Mirrored extension',
        }],
      }))
      return
    }
    if (path.startsWith('/api/v1/repos/cflmy/marqdo-ext-mirror/releases')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify([{
        tag_name: 'v0.1.0',
        prerelease: false,
        draft: false,
        target_commitish: 'a'.repeat(40),
        created_at: '2026-12-01T00:00:00Z',
        body: 'Mirrored release',
        assets: [
          {
            name: 'demo-0.1.0-noarch.tar.gz',
            size: archiveBytes.byteLength,
            browser_download_url: 'https://primary.market.invalid/cflmy/marqdo-ext-mirror/releases/download/v0.1.0/demo-0.1.0-noarch.tar.gz',
          },
          {
            name: 'demo-0.1.0-noarch.tar.gz.sha256',
            size: 80,
            browser_download_url: 'https://primary.market.invalid/cflmy/marqdo-ext-mirror/releases/download/v0.1.0/demo-0.1.0-noarch.tar.gz.sha256',
          },
        ],
      }]))
      return
    }
    if (path.endsWith('.sha256')) {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`${sha256}  demo-0.1.0-noarch.tar.gz\n`)
      return
    }
    if (path.endsWith('.tar.gz')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(archiveBytes)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>(resolve => mirror.listen(0, '127.0.0.1', () => resolve()))
  const port = (mirror.address() as AddressInfo).port
  try {
    const layout = await ensureMdhHome(join(root, 'home'))
    const network = await EgressClient.open(layout, {
      releaseAuthority: 'https://primary.market.invalid',
      allowLoopback: [`127.0.0.1:${port}`],
      mirrors: { market: `http://127.0.0.1:${port}` },
      audit: false,
    })
    const market = new MarketIndexService(layout, network)
    await market.saveConfig({
      schema: 'marqdo.mqdh.market',
      schema_version: 1,
      cache_ttl_ms: 60_000,
      offline: false,
      sources: [{
        id: 'mirrored', kind: 'gitea', label: 'Mirrored Gitea',
        base: 'https://primary.market.invalid',
        path: null, owners: ['cflmy'], topics: ['marqdo-ext'], repositories: [], default_kind: 'ext',
      }],
    })
    const index = await market.refresh({ force: true })
    assert.ok(mirrorHits >= 3)
    assert.equal(index.sources[0]?.status, 'ok')
    assert.equal(index.entries.length, 1)
    assert.equal(index.entries[0]?.id, 'marqdo-ext-mirror')

    const capabilities = new CapabilityStore({
      layout, network, market,
      cli: async () => undefined, toolHome: async () => undefined, workspace: () => join(root, 'ws'),
    })
    const installed = await capabilities.install('mirrored:ext:marqdo-ext-mirror')
    assert.equal(installed.activated, true)
    assert.equal(installed.version.sha256, sha256)
  } finally {
    mirror.close()
    await rm(root, { recursive: true, force: true })
  }
})
