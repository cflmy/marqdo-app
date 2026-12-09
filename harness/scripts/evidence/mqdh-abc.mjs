#!/usr/bin/env node
/**
 * Real A→B→C application update evidence for the frozen container.
 *
 * Stages the built MQDH application and Node runtime, publishes three
 * increasing application layers through the same signed release manifest the
 * updater consumes, then installs A, B and C into one `MQDH_INSTALL_ROOT` and
 * starts each activated tree with the activated Node layer. The updater host
 * code is the current working tree, so the host under test does not change
 * between A, B and C.
 *
 * Run after `pnpm run build`:
 *   node --import tsx/esm scripts/evidence/mqdh-abc.mjs --out .ci/abc
 */
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

import { ensureMdhHome } from '../../packages/marqdo/harness/src/core/home.ts'
import { AppUpdater } from '../../packages/marqdo/harness/src/distribution/updater.ts'
import { EgressClient } from '../../packages/marqdo/harness/src/network/client.ts'
import { detectPlatform } from '../../packages/marqdo/harness/src/platform/detect.ts'
import {
  APP_RELEASE_SCHEMA, APP_RELEASE_SCHEMA_VERSION, applicationAssetNameFor, signAppReleaseManifest,
} from '../../packages/marqdo/harness/src/release/manifest.ts'

const repo = resolve(import.meta.dirname, '..', '..')
const argv = process.argv.slice(2)
const outIndex = argv.indexOf('--out')
const out = resolve(outIndex === -1 ? join(repo, '.ci', 'abc') : argv[outIndex + 1])

/** Run one command with inherited stdio. */
function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: 'pipe', ...options })
}

/** SHA-256 of one file. */
async function digest(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

/** Read the current source commit (the frozen host identity). */
function sourceSha() {
  return (process.env.MQDH_SOURCE_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: repo })).trim()
}

/** Build one application layer for `version` from the staged base tree. */
async function applicationLayer(version, baseArchive, work, target, sha) {
  const extract = join(work, `tree-${version}`)
  await mkdir(extract, { recursive: true })
  run('tar', ['-xzf', baseArchive, '-C', extract])
  const top = execFileSync('sh', ['-c', `find . -mindepth 1 -maxdepth 1 -type d | head -1`], { cwd: extract, encoding: 'utf8' }).trim().replace(/^\.\//, '')
  const tree = join(extract, top)
  const packagePath = join(tree, 'packages', 'marqdo', 'harness', 'package.json')
  const manifest = JSON.parse(await readFile(packagePath, 'utf8'))
  manifest.version = version
  await writeFile(packagePath, `${JSON.stringify(manifest, null, 2)}\n`)
  const archive = join(work, `mqdh-app-${version}-${target}.tar.gz`)
  run('tar', ['-czf', archive, '-C', extract, top])
  const sha256 = await digest(archive)
  const name = applicationAssetNameFor(version, target, sha256)
  const finalPath = join(work, name)
  await writeFile(finalPath, await readFile(archive))
  await writeFile(`${finalPath}.sha256`, `${sha256}  ${name}\n`)
  return { path: finalPath, name, sha256, size: (await stat(finalPath)).size, source_sha: sha }
}

/** Build the signed manifest for one application layer and shared Node layer. */
async function buildManifest(layer, node, target, source, keys, work) {
  const payload = {
    schema: APP_RELEASE_SCHEMA,
    schema_version: APP_RELEASE_SCHEMA_VERSION,
    app: {
      name: 'marqdo-harness',
      command: 'mqdh',
      version: layer.version,
      source_sha: source,
      dsh_upstream_sha: JSON.parse(await readFile(join(repo, 'packages/marqdo/harness/package.json'), 'utf8')).dshUpstreamSha,
      node: `v${node.version}`,
    },
    platform: { target, os: 'linux', arch: 'x64', min_glibc: null, minimum_os: null },
    channel: 'stable',
    asset: { name: layer.name, size: layer.size, sha256: layer.sha256, target },
    node_artifact: {
      role: 'node', version: node.version, name: node.name, size: node.size, sha256: node.sha256, target,
    },
    compatibility: { cli: '>=3.0.0 <4.0.0', bundle: '>=0.1.0', protocols: { analysis: 3, observation: 1 }, node: '>=24.0.0' },
    known_limits: ['A→B→C evidence uses the same source tree with a version-only application change'],
    published_at: '2026-12-09T00:00:00.000Z',
  }
  const signed = signAppReleaseManifest(payload, keys.privateKey, keys.publicKey)
  const text = `${JSON.stringify(signed, null, 2)}\n`
  await writeFile(join(work, `manifest-${layer.version}.json`), text)
  await writeFile(join(work, `manifest-${layer.version}.sig`), `${JSON.stringify(signed.signature, null, 2)}\n`)
  return text
}

/** Serve one Gitea-compatible release list and its assets. */
async function serve(releases) {
  const server = createServer(async (req, res) => {
    const url = req.url ?? ''
    const origin = `http://127.0.0.1:${server.address().port}`
    if (url.startsWith('/api/v1/repos/cflmy/marqdo-app-harness/releases')) {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(releases.map(release => ({
        tag_name: release.tag,
        prerelease: false,
        draft: false,
        target_commitish: release.source_sha,
        body: release.notes,
        assets: [
          { name: 'mqdh-release.json', size: Buffer.byteLength(release.manifest), browser_download_url: `${origin}/assets/${release.tag}/mqdh-release.json` },
          { name: 'mqdh-release.json.sig', size: Buffer.byteLength(release.signature), browser_download_url: `${origin}/assets/${release.tag}/mqdh-release.json.sig` },
          { name: release.name, size: release.size, browser_download_url: `${origin}/assets/${release.tag}/app.tar.gz` },
          { name: release.node.name, size: release.node.size, browser_download_url: `${origin}/assets/${release.tag}/node.tar.gz` },
        ],
      }))))
      return
    }
    const match = /^\/assets\/([^/]+)\/(.+)$/.exec(url)
    if (match === null) { res.statusCode = 404; res.end(); return }
    const release = releases.find(candidate => candidate.tag === match[1])
    if (release === undefined) { res.statusCode = 404; res.end(); return }
    if (match[2] === 'mqdh-release.json') { res.end(release.manifest); return }
    if (match[2] === 'mqdh-release.json.sig') { res.end(release.signature); return }
    if (match[2] === 'app.tar.gz') { res.end(await readFile(release.path)); return }
    if (match[2] === 'node.tar.gz') { res.end(await readFile(release.node.path)); return }
    res.statusCode = 404
    res.end()
  })
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolveListen())
  })
  return { server, authority: `http://127.0.0.1:${server.address().port}` }
}

const platform = await detectPlatform(join(tmpdir(), 'mqdh-abc-platform'))
if (platform.target !== 'x86_64-unknown-linux-gnu') {
  throw new Error(`A→B→C evidence currently requires the Linux x86_64 target, got ${platform.target}`)
}
await mkdir(out, { recursive: true })
const work = await mkdtemp(join(tmpdir(), 'mqdh-abc-'))
const report = { schema: 'marqdo.mqdh.abc-evidence', generated_at: new Date().toISOString(), target: platform.target, source_sha: sourceSha(), steps: [], versions: [] }
const keys = generateKeyPairSync('ed25519')
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
let server = null
try {
  // One Node layer, reused by every application version.
  run(process.execPath, [join(repo, 'scripts/tauri/stage-runtime.mjs'), '--mode', 'layered', '--format', 'gz', '--target', platform.target, '--out', join(work, 'stage')], { cwd: repo })
  const stage = JSON.parse(await readFile(join(work, 'stage', `runtime-stage-${platform.target}.json`), 'utf8'))
  const baseApp = join(work, 'stage', basename(stage.app.path))
  const nodeSource = join(work, 'stage', basename(stage.node.path))
  report.steps.push({ step: 'stage', app: baseApp, node: nodeSource, node_version: stage.nodeVersion })
  const nodeSha = await digest(nodeSource)
  const nodeName = `mqdh-node-${stage.nodeVersion}-${platform.target}-${nodeSha}.tar.gz`
  const nodePath = join(work, nodeName)
  await writeFile(nodePath, await readFile(nodeSource))
  await writeFile(`${nodePath}.sha256`, `${nodeSha}  ${nodeName}\n`)
  const node = { version: stage.nodeVersion, name: nodeName, path: nodePath, sha256: nodeSha, size: (await stat(nodePath)).size }

  const layers = []
  for (const version of ['4.0.0', '4.1.0', '4.2.0']) {
    const layer = await applicationLayer(version, baseApp, work, platform.target, report.source_sha)
    layer.version = version
    layer.manifest = await buildManifest(layer, node, platform.target, report.source_sha, { privateKey, publicKey }, work)
    layer.signature = await readFile(join(work, `manifest-${version}.sig`), 'utf8')
    layer.tag = `mqdh-v${version}`
    layer.notes = `A→B→C evidence application ${version}`
    layers.push(layer)
    report.versions.push({ version, asset: layer.name, sha256: layer.sha256, size: layer.size })
  }

  const releases = layers.map(layer => ({ ...layer, node }))
  const served = await serve(releases)
  server = served.server
  const root = await mkdtemp(join(tmpdir(), 'mqdh-abc-run-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const installRoot = join(root, 'install')
  const host = served.authority.replace(/^http:\/\//, '')
  const network = await EgressClient.open(layout, { releaseAuthority: served.authority, allowLoopback: [host], audit: false })
  const updater = new AppUpdater({ layout, network, installRoot, publicKeyPem: publicKey, checkIntervalMs: 0 })
  report.install_root = installRoot
  try {
    for (const layer of layers) {
      const plan = await updater.plan({ version: layer.version })
      report.steps.push({ step: 'plan', version: layer.version, plan_id: plan.plan_id, node_install_id: plan.target.node?.install_id ?? null })
      await updater.install({ confirm: true, version: layer.version, plan: plan.plan_id })
      const pointer = await updater.current()
      if (pointer === null || pointer.version !== layer.version) throw new Error(`activation did not select ${layer.version}`)
      const nodeBinary = join(installRoot, 'node', pointer.node.install_id, process.platform === 'win32' ? 'node.exe' : 'node')
      const output = execFileSync(nodeBinary, [join(installRoot, 'versions', pointer.install_id, 'scripts', 'mqdh.mjs'), '--version'], {
        encoding: 'utf8',
        env: { ...process.env, MQDH_HOME: join(root, 'home'), MQDH_SKIP_UPDATE_CHECK: '1' },
        cwd: join(installRoot, 'versions', pointer.install_id),
      })
      if (!output.includes(layer.version)) throw new Error(`activated tree reported ${output.trim()} for ${layer.version}`)
      report.steps.push({
        step: 'activate', version: layer.version, install_id: pointer.install_id,
        node_install_id: pointer.node.install_id, node_source: nodeBinary,
        reported: output.trim().split('\n').at(-1),
      })
    }
    // One rollback keeps the previous application + Node combination runnable.
    const rolled = await updater.rollback({ confirm: true })
    const rollbackOutput = execFileSync(join(installRoot, 'node', rolled.node.install_id, process.platform === 'win32' ? 'node.exe' : 'node'), [join(installRoot, 'versions', rolled.install_id, 'scripts', 'mqdh.mjs'), '--version'], {
      encoding: 'utf8',
      env: { ...process.env, MQDH_HOME: join(root, 'home'), MQDH_SKIP_UPDATE_CHECK: '1' },
      cwd: join(installRoot, 'versions', rolled.install_id),
    })
    report.steps.push({ step: 'rollback', version: rolled.version, install_id: rolled.install_id, node_install_id: rolled.node.install_id, reported: rollbackOutput.trim().split('\n').at(-1) })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
  report.status = 'PASS'
} catch (error) {
  report.status = 'FAIL'
  report.error = error instanceof Error ? error.message : String(error)
  throw error
} finally {
  if (server !== null) { server.closeAllConnections(); server.close() }
  await writeFile(join(out, 'abc-evidence.json'), `${JSON.stringify(report, null, 2)}\n`)
  await writeFile(join(out, 'abc-evidence.md'), [
    '# MQDH frozen-host A→B→C evidence',
    '',
    `- status: \`${report.status}\``,
    `- source: \`${report.source_sha}\``,
    `- target: \`${report.target}\``,
    `- generated: ${report.generated_at}`,
    '',
    '| step | version | install id | Node layer | reported |',
    '| --- | --- | --- | --- | --- |',
    ...report.steps.filter(step => step.step === 'activate' || step.step === 'rollback')
      .map(step => `| ${step.step} | ${step.version} | \`${step.install_id}\` | \`${step.node_install_id}\` | \`${step.reported}\` |`),
    '',
  ].join('\n'))
  await rm(work, { recursive: true, force: true })
}
process.stdout.write(`${JSON.stringify({ status: report.status, out, versions: report.versions }, null, 2)}\n`)
