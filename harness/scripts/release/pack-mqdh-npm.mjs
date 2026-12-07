#!/usr/bin/env node
/**
 * Build a single slim, publishable npm package for MQDH (default unscoped name: `mqdh`).
 *
 * Uses tsdown (Rolldown) to compile @marqdo/* TypeScript entrypoints to minimal ESM JS,
 * bundles internal workspace packages + apps/web/dist via `bundledDependencies`
 * (avoiding publishing hundreds of internal @deepseek-ai/* packages), and leaves
 * public npm external / native dependencies in `dependencies` so `npm install -g mqdh`
 * (via npm or npmmirror) installs only the current platform's native binaries.
 *
 * Usage:
 *   node scripts/release/pack-mqdh-npm.mjs [--name mqdh] [--out .ci/npm]
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import {
  isBannedPackageName,
  shouldExcludePackageEntry,
} from '../tauri/stage-runtime.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..')

/**
 * External packages bundled directly (pruned) rather than fetched from npm,
 * e.g. to prevent npm from pulling optional 145 MB libreoffice-kit-wasm engines.
 */
const FORCE_BUNDLED_EXTERNALS = new Set([
  '@deepseek-ai/libreoffice-kit',
])

const MQDH_WORKSPACE_ROOTS = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@marqdo/mqdh-bundle',
  '@marqdo/mqdh-harness',
  '@marqdo/mqdh-ui',
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-atomic-write',
  '@deepseek-ai/dsh-cmdline',
  '@deepseek-ai/dsh-home-paths',
  '@deepseek-ai/dsh-http-proxy',
  '@deepseek-ai/dsh-launch-environment',
  '@deepseek-ai/dsh-official-bundles',
  '@deepseek-ai/dsh-plugin-manager',
  '@deepseek-ai/dsh-hmr',
  '@deepseek-ai/cordis',
  '@deepseek-ai/cordis-plugin-group',
  '@deepseek-ai/cordis-plugin-include',
  '@deepseek-ai/cordis-plugin-loader',
  '@deepseek-ai/cordis-plugin-timer',
  '@deepseek-ai/schemastery',
]

const CLI_DIRECT_EXTERNALS = [
  'commander',
  'js-yaml',
  'node-addon-require-builtin',
]

function scanWorkspacePackages(repoRoot) {
  const wsPkgs = new Map()
  const scan = (base) => {
    if (!existsSync(base)) return
    for (const entry of readdirSync(base)) {
      const p = join(base, entry)
      const pj = join(p, 'package.json')
      if (existsSync(pj)) {
        const manifest = JSON.parse(readFileSync(pj, 'utf8'))
        if (manifest.name) wsPkgs.set(manifest.name, { dir: p, manifest })
      } else if (lstatSync(p).isDirectory() && entry !== 'node_modules') {
        for (const sub of readdirSync(p)) {
          const sp = join(p, sub)
          const spj = join(sp, 'package.json')
          if (existsSync(spj)) {
            const manifest = JSON.parse(readFileSync(spj, 'utf8'))
            if (manifest.name) wsPkgs.set(manifest.name, { dir: sp, manifest })
          }
        }
      }
    }
  }
  for (const top of ['apps', 'packages', 'vendor', 'native']) {
    scan(join(repoRoot, top))
  }
  return wsPkgs
}

function resolveDepRealDir(depName, bases) {
  for (const base of bases) {
    const cand = join(base, depName)
    if (existsSync(cand)) {
      try { return realpathSync(cand) } catch { return cand }
    }
  }
  return null
}

function copyPrunedPackage(srcDir, destDir, pkgName, manifest, isMarqdoPkg, relPrefix = '') {
  const target = { platform: 'linux', arch: 'x64' }
  mkdirSync(destDir, { recursive: true })
  for (const entry of readdirSync(srcDir)) {
    if (entry === 'node_modules') continue
    const srcPath = join(srcDir, entry)
    const relPath = relPrefix ? `${relPrefix}/${entry}` : entry
    let st
    try { st = lstatSync(srcPath) } catch { continue }
    if (st.isSymbolicLink()) {
      try { st = statSync(srcPath) } catch { continue }
    }
    const isDir = st.isDirectory()
    if (shouldExcludePackageEntry(pkgName, relPath, isDir, target, manifest, isMarqdoPkg)) continue
    const destPath = join(destDir, entry)
    if (isDir) {
      copyPrunedPackage(srcPath, destPath, pkgName, manifest, isMarqdoPkg, relPath)
    } else if (st.isFile()) {
      copyFileSync(srcPath, destPath)
      if (process.platform !== 'win32' && (st.mode & 0o111) !== 0) {
        chmodSync(destPath, st.mode & 0o777)
      }
    }
  }
}

function sanitizeBundledManifest(manifest, wsPkgs, resolvedExternals) {
  const out = {
    name: manifest.name,
    version: manifest.version ?? '0.0.0',
    type: manifest.type ?? 'module',
    license: manifest.license ?? 'MIT',
  }
  if (manifest.main) out.main = manifest.main
  if (manifest.exports) out.exports = manifest.exports
  if (manifest.bin) out.bin = manifest.bin
  if (manifest.dsh) out.dsh = manifest.dsh

  const rewriteMap = (deps) => {
    if (!deps || typeof deps !== 'object') return undefined
    const next = {}
    for (const [dep, spec] of Object.entries(deps)) {
      if (isBannedPackageName(dep)) continue
      if (wsPkgs.has(dep)) {
        next[dep] = wsPkgs.get(dep).manifest.version ?? '0.0.0'
      } else if (resolvedExternals.has(dep)) {
        next[dep] = resolvedExternals.get(dep)
      } else if (typeof spec === 'string' && !spec.startsWith('workspace:')) {
        next[dep] = spec
      }
    }
    return Object.keys(next).length > 0 ? next : undefined
  }

  const deps = rewriteMap(manifest.dependencies)
  if (deps) out.dependencies = deps
  const peers = rewriteMap(manifest.peerDependencies)
  if (peers) out.peerDependencies = peers
  // Strip optionalDependencies on force-bundled packages like @deepseek-ai/libreoffice-kit
  // so npm never downloads 145 MB libreoffice-kit-wasm.
  if (!FORCE_BUNDLED_EXTERNALS.has(manifest.name)) {
    const opt = rewriteMap(manifest.optionalDependencies)
    if (opt) out.optionalDependencies = opt
  }
  return out
}

function bundleMarqdoWithTsdown(repoRoot, stageDir) {
  const tsdownBin = join(repoRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsdown.cmd' : 'tsdown')
  if (!existsSync(tsdownBin)) {
    throw new Error(`pack-mqdh-npm: tsdown binary not found at ${tsdownBin}`)
  }

  const harnessDir = join(stageDir, 'packages', 'marqdo', 'harness')
  const bundleDir = join(stageDir, 'packages', 'marqdo', 'bundle')
  const uiDir = join(stageDir, 'packages', 'marqdo', 'ui')
  mkdirSync(join(harnessDir, 'lib'), { recursive: true })
  mkdirSync(join(bundleDir, 'lib'), { recursive: true })
  mkdirSync(join(uiDir, 'lib'), { recursive: true })

  // Bundle @marqdo/mqdh-harness TS entrypoints via tsdown (Rolldown) with --no-config
  // so it does not load the monorepo root tsdown.config.ts workspace fan-out.
  execFileSync(tsdownBin, [
    join(repoRoot, 'packages', 'marqdo', 'harness', 'src', 'index.ts'),
    join(repoRoot, 'packages', 'marqdo', 'harness', 'src', 'web', 'index.ts'),
    join(repoRoot, 'packages', 'marqdo', 'harness', 'src', 'cli', 'main.ts'),
    join(repoRoot, 'packages', 'marqdo', 'harness', 'src', 'version.ts'),
    '--no-config',
    '--out-dir', join(harnessDir, 'lib'),
    '--format', 'esm',
    '--platform', 'node',
    '--target', 'node24',
    '--no-dts',
    '--deps.neverBundle', '@deepseek-ai/cordis',
    '--deps.neverBundle', '@deepseek-ai/schemastery',
    '--deps.neverBundle', '@deepseek-ai/dsh-tools',
    '--deps.neverBundle', '@deepseek-ai/dsh-host-webserver',
    '--deps.neverBundle', '@deepseek-ai/dsh-api-workspace-controller',
  ], { cwd: join(repoRoot, 'packages', 'marqdo', 'harness'), stdio: 'inherit' })

  // Copy static assets & manifest for @marqdo/mqdh-harness (pointing to compiled lib/*.mjs).
  const harnessSrcManifest = JSON.parse(readFileSync(join(repoRoot, 'packages', 'marqdo', 'harness', 'package.json'), 'utf8'))
  const assetsSrc = join(repoRoot, 'packages', 'marqdo', 'harness', 'assets')
  if (existsSync(assetsSrc)) {
    copyPrunedPackage(assetsSrc, join(harnessDir, 'assets'), '@marqdo/mqdh-harness', harnessSrcManifest, true)
  }
  const findEmitted = (libRoot, candidates) => {
    for (const c of candidates) {
      if (existsSync(join(libRoot, c))) return `./lib/${c}`
    }
    throw new Error(`pack-mqdh-npm: cannot locate emitted bundle among ${candidates.join(', ')} in ${libRoot} (actual: ${readdirSync(libRoot).join(', ')})`)
  }
  const harnessMain = findEmitted(join(harnessDir, 'lib'), ['index.mjs', 'index.js'])
  const harnessWeb = findEmitted(join(harnessDir, 'lib'), ['web/index.mjs', 'web/index.js', 'index2.mjs', 'index2.js'])
  const harnessCli = findEmitted(join(harnessDir, 'lib'), ['cli/main.mjs', 'cli/main.js', 'main.mjs', 'main.js'])
  const harnessVersion = findEmitted(join(harnessDir, 'lib'), ['version.mjs', 'version.js'])

  writeFileSync(join(harnessDir, 'package.json'), `${JSON.stringify({
    name: harnessSrcManifest.name,
    version: harnessSrcManifest.version,
    description: harnessSrcManifest.description,
    type: 'module',
    license: harnessSrcManifest.license,
    dshUpstreamSha: harnessSrcManifest.dshUpstreamSha,
    main: harnessMain,
    exports: {
      '.': harnessMain,
      './web': harnessWeb,
      './cli': harnessCli,
      './version': harnessVersion,
      './package.json': './package.json',
    },
  }, null, 2)}\n`)

  // Bundle @marqdo/mqdh-bundle.
  execFileSync(tsdownBin, [
    join(repoRoot, 'packages', 'marqdo', 'bundle', 'src', 'index.ts'),
    '--no-config',
    '--out-dir', join(bundleDir, 'lib'),
    '--format', 'esm',
    '--platform', 'node',
    '--target', 'node24',
    '--no-dts',
    '--deps.neverBundle', '@deepseek-ai/cordis',
    '--deps.neverBundle', '@marqdo/mqdh-harness',
    '--deps.neverBundle', '@marqdo/mqdh-ui',
  ], { cwd: join(repoRoot, 'packages', 'marqdo', 'bundle'), stdio: 'inherit' })
  const bundleSrcManifest = JSON.parse(readFileSync(join(repoRoot, 'packages', 'marqdo', 'bundle', 'package.json'), 'utf8'))
  copyFileSync(join(repoRoot, 'packages', 'marqdo', 'bundle', 'cordis.patch.yml'), join(bundleDir, 'cordis.patch.yml'))
  const bundleMain = findEmitted(join(bundleDir, 'lib'), ['index.mjs', 'index.js'])
  writeFileSync(join(bundleDir, 'package.json'), `${JSON.stringify({
    name: bundleSrcManifest.name,
    version: bundleSrcManifest.version,
    description: bundleSrcManifest.description,
    type: 'module',
    license: bundleSrcManifest.license,
    main: bundleMain,
    exports: {
      '.': bundleMain,
      './cordis.patch.yml': './cordis.patch.yml',
      './package.json': './package.json',
    },
    dsh: bundleSrcManifest.dsh,
    dependencies: {
      '@marqdo/mqdh-harness': harnessSrcManifest.version,
      '@marqdo/mqdh-ui': '0.1.0',
    },
  }, null, 2)}\n`)

  // Copy prebuilt @marqdo/mqdh-ui (already built with tsdown by pnpm run build:artifacts).
  const uiSrcDir = join(repoRoot, 'packages', 'marqdo', 'ui')
  const uiSrcManifest = JSON.parse(readFileSync(join(uiSrcDir, 'package.json'), 'utf8'))
  if (existsSync(join(uiSrcDir, 'lib'))) {
    copyPrunedPackage(uiSrcDir, uiDir, '@marqdo/mqdh-ui', uiSrcManifest, false)
  } else {
    execFileSync(tsdownBin, [
      join(uiSrcDir, 'src', 'index.ts'),
      '--out-dir', join(uiDir, 'lib'),
      '--format', 'esm',
      '--platform', 'node',
      '--target', 'node24',
      '--no-dts',
      '--external', '@deepseek-ai/cordis',
    ], { cwd: repoRoot, stdio: 'inherit' })
    const uiMain = findEmitted(join(uiDir, 'lib'), ['index.mjs', 'index.js'])
    writeFileSync(join(uiDir, 'package.json'), `${JSON.stringify({
      name: uiSrcManifest.name,
      version: uiSrcManifest.version ?? '0.1.0',
      type: 'module',
      license: uiSrcManifest.license ?? 'MIT',
      main: uiMain,
      exports: { '.': uiMain, './package.json': './package.json' },
    }, null, 2)}\n`)
  }

  return { harnessMain, harnessWeb, harnessCli, harnessVersion }
}

function writeNpmLauncher(stageDir, harnessCliRel, harnessVersionRel) {
  const binDir = join(stageDir, 'bin')
  mkdirSync(binDir, { recursive: true })
  const launcher = `#!/usr/bin/env node
import { access, chmod, mkdir, readFile, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const productCommands = new Set(['bootstrap', 'status', 'doctor', 'repair', 'report', 'update', 'network', 'uninstall', 'help'])

const bundledRuntimeDeps = join(root, 'runtime-deps')
if (!process.env.MQDH_BOOTSTRAP_OFFLINE && existsSync(bundledRuntimeDeps)) {
  process.env.MQDH_BOOTSTRAP_OFFLINE = bundledRuntimeDeps
}

function resolveHome() {
  const configured = process.env.MQDH_HOME?.trim()
  if (configured) return resolve(configured)
  const xdg = process.env.XDG_DATA_HOME?.trim()
  return xdg ? join(xdg, 'marqdo-harness') : join(homedir(), '.local', 'share', 'marqdo-harness')
}

async function exists(path) {
  try { await access(path, constants.F_OK); return true } catch { return false }
}

async function findDsh() {
  const override = process.env.MQDH_DSH_BIN?.trim()
  const candidates = [
    override,
    join(root, 'apps', 'cli', 'lib', 'bin.js'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate
  }
  throw new Error('mqdh: bundled dsh launcher not found')
}

async function ensureProfile(dshHome) {
  const profileDir = join(dshHome, 'profiles', 'mqdh')
  const nodeModules = join(profileDir, 'node_modules', '@marqdo')
  await mkdir(nodeModules, { recursive: true, mode: 0o700 })
  await chmod(profileDir, 0o700)
  const manifest = {
    name: 'mqdh-profile',
    private: true,
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@marqdo/mqdh-bundle'],
      },
    },
  }
  const manifestPath = join(profileDir, 'package.json')
  const current = await readFile(manifestPath, 'utf8').catch(() => '')
  if (current !== \`\${JSON.stringify(manifest, null, 2)}\\n\`) {
    await writeFile(manifestPath, \`\${JSON.stringify(manifest, null, 2)}\\n\`, { mode: 0o600 })
  }
  for (const [name, target] of [
    ['mqdh-bundle', join(root, 'packages', 'marqdo', 'bundle')],
    ['mqdh-harness', join(root, 'packages', 'marqdo', 'harness')],
    ['mqdh-ui', join(root, 'packages', 'marqdo', 'ui')],
  ]) {
    const link = join(nodeModules, name)
    const kind = process.platform === 'win32' ? 'junction' : 'dir'
    await rmdir(link).catch(() => unlink(link).catch(() => undefined))
    await symlink(target, link, kind)
  }
  return profileDir
}

async function launchWorkbench() {
  const home = resolveHome()
  await mkdir(home, { recursive: true, mode: 0o700 })
  await chmod(home, 0o700)
  const dshHome = join(home, 'harness')
  await mkdir(dshHome, { recursive: true, mode: 0o700 })
  await ensureProfile(dshHome)
  const dsh = await findDsh()
  const child = spawn(process.execPath, [dsh, '--profile', 'mqdh', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: {
      ...process.env,
      DSH_HOME: dshHome,
      MQDH_HOME: home,
      MQDH_WORKSPACE: process.env.MQDH_WORKSPACE?.trim() || join(home, 'workspaces', 'default'),
    },
  })
  const forward = (signal) => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  }
  process.on('SIGINT', () => forward('SIGINT'))
  process.on('SIGTERM', () => forward('SIGTERM'))
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    else process.exit(code ?? 1)
  })
}

async function productMain(args) {
  const sourceSha = await readFile(join(root, 'SOURCE_SHA'), 'utf8').catch(() => '')
  if (sourceSha.trim() !== '') process.env.MQDH_SOURCE_SHA ??= sourceSha.trim()
  if (args[0] === '--version' || args[0] === '-V') {
    const { APP_VERSION } = await import(pathToFileURL(join(root, 'packages', 'marqdo', 'harness', ${JSON.stringify(harnessVersionRel)})).href)
    process.stdout.write(\`mqdh \${APP_VERSION}\\n\`)
    return 0
  }
  const { runProductCli } = await import(pathToFileURL(join(root, 'packages', 'marqdo', 'harness', ${JSON.stringify(harnessCliRel)})).href)
  return await runProductCli(args)
}

const args = process.argv.slice(2)
if (args[0] !== undefined && (productCommands.has(args[0]) || args[0] === '--version' || args[0] === '-V')) {
  productMain(args).then(code => process.exit(code)).catch((error) => {
    process.stderr.write(\`mqdh: \${error instanceof Error ? error.message : String(error)}\\n\`)
    process.exit(1)
  })
} else {
  launchWorkbench().catch((error) => {
    process.stderr.write(\`mqdh: \${error instanceof Error ? error.message : String(error)}\\n\`)
    process.exit(1)
  })
}
`
  const binPath = join(binDir, 'mqdh.mjs')
  writeFileSync(binPath, launcher, { mode: 0o755 })
  if (process.platform !== 'win32') chmodSync(binPath, 0o755)
}

function main() {
  const { values } = parseArgs({
    options: {
      name: { type: 'string', default: 'mqdh' },
      out: { type: 'string', default: '.ci/npm' },
      'source-sha': { type: 'string' },
    },
    allowPositionals: false,
  })

  const packageName = values.name
  const outDir = resolve(REPO_ROOT, values.out)
  mkdirSync(outDir, { recursive: true })

  if (!existsSync(join(REPO_ROOT, 'apps', 'cli', 'lib', 'bin.js'))) {
    throw new Error('pack-mqdh-npm: apps/cli/lib/bin.js missing; run pnpm run build:artifacts first')
  }
  if (!existsSync(join(REPO_ROOT, 'apps', 'web', 'dist', 'index.html'))) {
    throw new Error('pack-mqdh-npm: apps/web/dist/index.html missing; run pnpm run build:artifacts first')
  }

  const harnessManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'packages', 'marqdo', 'harness', 'package.json'), 'utf8'))
  const version = harnessManifest.version
  const sourceSha = values['source-sha']
    ?? process.env.MQDH_SOURCE_SHA
    ?? execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

  const wsPkgs = scanWorkspacePackages(REPO_ROOT)

  // Walk MQDH workspace closure and collect direct public npm external versions.
  const visitedWs = new Set()
  const externalVersions = new Map() // pkgName -> exact locked version
  const forceBundledDirs = new Map() // pkgName -> realDir

  const recordExternal = (depName, searchBases) => {
    if (isBannedPackageName(depName)) return
    const realDir = resolveDepRealDir(depName, searchBases)
    if (!realDir) return
    const pj = join(realDir, 'package.json')
    if (!existsSync(pj)) return
    const m = JSON.parse(readFileSync(pj, 'utf8'))
    if (FORCE_BUNDLED_EXTERNALS.has(depName)) {
      forceBundledDirs.set(depName, realDir)
      // Still pull non-optional dependencies of force-bundled packages from public npm.
      const siblingNm = depName.startsWith('@') ? dirname(dirname(realDir)) : dirname(realDir)
      for (const subDep of Object.keys(m.dependencies ?? {})) {
        if (!isBannedPackageName(subDep)) {
          recordExternal(subDep, [join(realDir, 'node_modules'), siblingNm, join(REPO_ROOT, 'node_modules')])
        }
      }
      return
    }
    if (!externalVersions.has(depName) && typeof m.version === 'string') {
      externalVersions.set(depName, m.version)
    }
  }

  const queue = [...MQDH_WORKSPACE_ROOTS]
  while (queue.length > 0) {
    const wsName = queue.shift()
    if (visitedWs.has(wsName) || isBannedPackageName(wsName)) continue
    const pkg = wsPkgs.get(wsName)
    if (!pkg) continue
    visitedWs.add(wsName)
    for (const sec of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const dep of Object.keys(pkg.manifest[sec] ?? {})) {
        if (isBannedPackageName(dep)) continue
        if (wsPkgs.has(dep)) {
          if (!visitedWs.has(dep)) queue.push(dep)
        } else {
          recordExternal(dep, [join(pkg.dir, 'node_modules'), join(REPO_ROOT, 'node_modules')])
        }
      }
    }
  }
  for (const dep of CLI_DIRECT_EXTERNALS) {
    recordExternal(dep, [join(REPO_ROOT, 'apps', 'cli', 'node_modules'), join(REPO_ROOT, 'node_modules')])
  }

  const workDir = mkdtempSync(join(tmpdir(), 'mqdh-npm-pack-'))
  try {
    const stageDir = join(workDir, 'pkg')
    mkdirSync(stageDir, { recursive: true })
    writeFileSync(join(stageDir, 'SOURCE_SHA'), `${sourceSha}\n`)
    copyFileSync(join(REPO_ROOT, 'LICENSE'), join(stageDir, 'LICENSE'))
    if (existsSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'))) {
      copyFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), join(stageDir, 'THIRD_PARTY_NOTICES.md'))
    }
    writeFileSync(join(stageDir, 'README.md'), [
      `# ${packageName}`,
      '',
      'Marqdo Harness (MQDH) — lightweight Node 24+ developer CLI and local workbench for the Marqdo ecosystem.',
      '',
      '## Install',
      '',
      '```sh',
      `npm install -g ${packageName}`,
      '# China mirror (npmmirror):',
      `npm install -g ${packageName} --registry=https://registry.npmmirror.com`,
      '```',
      '',
      '## Usage',
      '',
      '```sh',
      'mqdh --version',
      'mqdh bootstrap --json',
      'mqdh status --json',
      'mqdh doctor --json',
      'mqdh',
      '```',
      '',
      'Marqdo ecosystem runtimes (`marqdo` CLI, standard library, Knowledge, View) are installed on demand into `MQDH_HOME` with SHA-256 verification and GitHub/Gitee mirror fallback.',
      '',
    ].join('\n'))

    // 1. Bundle @marqdo/* TypeScript packages using tsdown.
    const { harnessCli, harnessVersion } = bundleMarqdoWithTsdown(REPO_ROOT, stageDir)

    // 2. Write bin/mqdh.mjs launcher.
    writeNpmLauncher(stageDir, harnessCli.replace(/^\.\//, ''), harnessVersion.replace(/^\.\//, ''))

    // 3. Stage apps/cli/lib/*.js + trimmed apps/cli/package.json.
    const cliDest = join(stageDir, 'apps', 'cli')
    mkdirSync(join(cliDest, 'lib'), { recursive: true })
    const cliSrcManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'cli', 'package.json'), 'utf8'))
    const cliRuntimeDeps = {}
    for (const wsName of [...visitedWs].sort()) {
      cliRuntimeDeps[wsName] = wsPkgs.get(wsName).manifest.version ?? '0.0.0'
    }
    for (const dep of CLI_DIRECT_EXTERNALS) {
      if (externalVersions.has(dep)) cliRuntimeDeps[dep] = externalVersions.get(dep)
    }
    writeFileSync(join(cliDest, 'package.json'), `${JSON.stringify({
      name: cliSrcManifest.name,
      version: cliSrcManifest.version,
      type: 'module',
      bin: cliSrcManifest.bin,
      exports: cliSrcManifest.exports,
      license: cliSrcManifest.license,
      dependencies: cliRuntimeDeps,
    }, null, 2)}\n`)
    for (const file of readdirSync(join(REPO_ROOT, 'apps', 'cli', 'lib'))) {
      if (file.endsWith('.js')) {
        copyFileSync(join(REPO_ROOT, 'apps', 'cli', 'lib', file), join(cliDest, 'lib', file))
      }
    }

    // 4. Materialize internal workspace packages + force-bundled externals under node_modules/
    //    so npm pack includes them via `bundleDependencies`.
    const stageNm = join(stageDir, 'node_modules')
    mkdirSync(stageNm, { recursive: true })
    const bundledNames = []
    const rootDependencies = {}

    for (const wsName of [...visitedWs].sort()) {
      if (wsName.startsWith('@marqdo/')) continue // copied from tsdown output below
      const pkg = wsPkgs.get(wsName)
      const dest = join(stageNm, ...wsName.split('/'))
      copyPrunedPackage(pkg.dir, dest, wsName, pkg.manifest, false)
      const cleanManifest = sanitizeBundledManifest(pkg.manifest, wsPkgs, externalVersions)
      writeFileSync(join(dest, 'package.json'), `${JSON.stringify(cleanManifest, null, 2)}\n`)
      bundledNames.push(wsName)
      rootDependencies[wsName] = cleanManifest.version
    }

    // Mirror compiled @marqdo/* into node_modules/@marqdo/ too.
    for (const [sub, pkgName] of [
      ['bundle', '@marqdo/mqdh-bundle'],
      ['harness', '@marqdo/mqdh-harness'],
      ['ui', '@marqdo/mqdh-ui'],
    ]) {
      const src = join(stageDir, 'packages', 'marqdo', sub)
      const dest = join(stageNm, ...pkgName.split('/'))
      const m = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'))
      copyPrunedPackage(src, dest, pkgName, m, true)
      bundledNames.push(pkgName)
      rootDependencies[pkgName] = m.version
    }

    // Copy force-bundled externals (e.g. @deepseek-ai/libreoffice-kit without 145 MB wasm).
    for (const [extName, realDir] of [...forceBundledDirs.entries()].sort()) {
      const m = JSON.parse(readFileSync(join(realDir, 'package.json'), 'utf8'))
      const dest = join(stageNm, ...extName.split('/'))
      copyPrunedPackage(realDir, dest, extName, m, false)
      const cleanManifest = sanitizeBundledManifest(m, wsPkgs, externalVersions)
      writeFileSync(join(dest, 'package.json'), `${JSON.stringify(cleanManifest, null, 2)}\n`)
      bundledNames.push(extName)
      rootDependencies[extName] = cleanManifest.version
    }

    // Add public npm external dependencies (installed from npm / npmmirror by the user).
    for (const [extName, extVer] of [...externalVersions.entries()].sort()) {
      rootDependencies[extName] = extVer
    }

    const rootManifest = {
      name: packageName,
      version,
      description: 'Marqdo Harness (MQDH): lightweight Node 24+ developer CLI and workbench for Marqdo',
      license: 'MIT',
      type: 'module',
      publishConfig: { access: 'public' },
      engines: { node: '^24.22.3 || >=26.13.1' },
      bin: { mqdh: 'bin/mqdh.mjs' },
      files: [
        'bin',
        'apps',
        'packages',
        'SOURCE_SHA',
        'README.md',
        'LICENSE',
        'THIRD_PARTY_NOTICES.md',
      ],
      repository: {
        type: 'git',
        url: 'git+https://github.com/cflmy/marqdo-app.git',
      },
      homepage: 'https://marqdo.com',
      keywords: ['marqdo', 'mqdh', 'markdown', 'executable-knowledge', 'agent-harness'],
      dependencies: rootDependencies,
      bundleDependencies: bundledNames.sort(),
    }
    writeFileSync(join(stageDir, 'package.json'), `${JSON.stringify(rootManifest, null, 2)}\n`)

    // 5. Run `npm pack` to produce the publishable tarball.
    const packOutput = execFileSync('npm', ['pack', '--pack-destination', outDir, '--json'], {
      cwd: stageDir,
      encoding: 'utf8',
    })
    const packed = JSON.parse(packOutput)[0]
    const tarballPath = join(outDir, packed.filename)
    const bytes = statSync(tarballPath).size
    const sha256 = createHash('sha256').update(readFileSync(tarballPath)).digest('hex')
    writeFileSync(`${tarballPath}.sha256`, `${sha256}  ${packed.filename}\n`)

    const summary = {
      schema: 'marqdo.mqdh.npm-package',
      schema_version: 1,
      name: packageName,
      version,
      source_sha: sourceSha,
      filename: packed.filename,
      path: tarballPath,
      bytes,
      mib: Number((bytes / (1024 * 1024)).toFixed(2)),
      unpackedSize: packed.unpackedSize,
      entryCount: packed.entryCount,
      sha256,
      bundledWorkspacePackages: bundledNames.length,
      externalNpmDependencies: externalVersions.size,
    }
    writeFileSync(join(outDir, 'npm-package.json'), `${JSON.stringify(summary, null, 2)}\n`)
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

if (import.meta.main) main()
