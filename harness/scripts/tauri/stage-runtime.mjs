#!/usr/bin/env node
/**
 * Unified, cross-platform MQDH minimal production runtime staging script.
 *
 * Replaces full-monorepo tar copies across Linux, macOS, and Windows:
 *   1. Walks ONLY the real MQDH runtime dependency closure (apps/cli runtime,
 *      @deepseek-ai/dsh-base, @deepseek-ai/dsh-web-app, @marqdo/mqdh-*).
 *   2. Excludes all devDependencies, experimental packages, apps/desktop, and
 *      heavy on-demand/third-party packages (codex, claude-agent-sdk,
 *      libreoffice-kit-*, chrome-devtools-frontend, tmeet, cua-driver,
 *      sherpa-onnx, etc.).
 *   3. Materializes a symlink-free, multi-version-safe node_modules tree with
 *      static file pruning (stripping *.map, *.d.ts, *.tsbuildinfo, tests/,
 *      docs/, unused src/, foreign prebuilds, .pdb/.lib/.a, .pnpm metadata).
 *   4. Produces xz-compressed (or gz) archives split into two decoupled layers:
 *      - Node runtime layer (`mqdh-node-*.tar.xz`, cached by Node version)
 *      - MQDH app layer (`mqdh-app-*.tar.xz`, updated independently on upgrades)
 *      and optionally a combined portable archive (`marqdo-harness-*.tar.gz`/`.tar.xz`).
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
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..')

/** Packages explicitly excluded from the core MQDH runtime closure (on-demand / non-MQDH). */
export const BANNED_PACKAGES = new Set([
  '@openai/codex',
  '@anthropic-ai/claude-agent-sdk',
  '@deepseek-ai/libreoffice-kit-wasm',
  '@deepseek-ai/libreoffice-kit-darwin-arm64',
  '@deepseek-ai/libreoffice-kit-darwin-x64',
  '@deepseek-ai/libreoffice-kit-win32-arm64',
  '@deepseek-ai/libreoffice-kit-win32-x64',
  'chrome-devtools-frontend',
  'chrome-devtools-mcp',
  '@tencentcloud/tmeet',
  '@trycua/cua-driver',
  'sherpa-onnx',
  'electron',
  'electron-builder',
  'electron-winstaller',
  'playwright',
  'playwright-core',
  'typescript',
  'vitest',
  'oxlint',
  'mermaid',
  'pdfjs-dist',
  '@napi-rs/canvas',
  'simple-icons',
  'exceljs',
])

const BANNED_PREFIXES = [
  '@deepseek-ai/libreoffice-kit-',
  '@deepseek-ai/dsh-experimental-',
  '@deepseek-ai/dsh-subagent-codex',
  '@deepseek-ai/dsh-subagent-claude-code',
  '@deepseek-ai/dsh-hooks-codex',
  '@deepseek-ai/dsh-hooks-claude-code',
  '@deepseek-ai/dsh-cua',
  '@openai/codex',
  '@anthropic-ai/claude-agent-sdk',
  '@trycua/',
  'sherpa-onnx-',
  '@types/',
  '@rolldown/',
  '@oxlint',
  '@esbuild/',
  'esbuild',
  '@mermaid-js/',
  '@napi-rs/canvas-',
  '@wecom/',
]

/** Root workspace packages required by the `mqdh` product profile + CLI launcher. */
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

/** Direct external dependencies of apps/cli/lib/*.js. */
const CLI_DIRECT_EXTERNALS = [
  'commander',
  'js-yaml',
  'node-addon-require-builtin',
]

export function isBannedPackageName(name) {
  if (BANNED_PACKAGES.has(name)) return true
  return BANNED_PREFIXES.some(prefix => name.startsWith(prefix))
}

export function targetToPlatformArch(target) {
  if (target.includes('windows')) {
    return { platform: 'win32', arch: target.startsWith('aarch64') ? 'arm64' : 'x64' }
  }
  if (target.includes('apple-darwin')) {
    return { platform: 'darwin', arch: target.startsWith('aarch64') ? 'arm64' : 'x64' }
  }
  return { platform: 'linux', arch: target.startsWith('aarch64') ? 'arm64' : 'x64' }
}

function acceptsPlatformField(values, current) {
  if (!Array.isArray(values) || values.length === 0) return true
  if (values.includes(`!${current}`)) return false
  if (values.length === 1 && values[0] === 'any') return true
  return values.includes(current) || values.every(v => typeof v === 'string' && v.startsWith('!'))
}

function supportsTarget(manifest, target) {
  return acceptsPlatformField(manifest.os, target.platform)
    && acceptsPlatformField(manifest.cpu, target.arch)
}

function manifestUsesDir(manifest, dirName) {
  const fields = {
    main: manifest.main,
    module: manifest.module,
    exports: manifest.exports,
    bin: manifest.bin,
    imports: manifest.imports,
  }
  const serialized = JSON.stringify(fields) ?? ''
  return serialized.includes(`/${dirName}/`)
    || serialized.includes(`"./${dirName}/`)
    || serialized.includes(`"${dirName}/`)
}

/**
 * Determine whether a file or directory inside a staged package should be omitted.
 * Extends apps/desktop/scripts/runtime-file-policy.ts uniformly across all three platforms.
 */
export function shouldExcludePackageEntry(pkgName, relPath, isDir, target, manifest, isMarqdoPkg) {
  const norm = relPath.replaceAll('\\', '/')
  const parts = norm.split('/')
  const name = parts.at(-1) ?? ''

  if (parts.some(p => ['.bin', '.pnpm', '.modules.yaml', '.pnpm-workspace-state-v1.json', '.yarn', '.github', '.git', '.cache'].includes(p))) {
    return 'package-manager/vcs metadata'
  }
  if (name === '.DS_Store' || name === 'Thumbs.db' || name === 'npm-debug.log') {
    return 'os/log noise'
  }
  if (!isDir) {
    if (/\.(?:[cm]?[jt]s|css)\.map$/u.test(name) || name.endsWith('.map')) return 'source map'
    if (/\.d\.[cm]?ts$/u.test(name)) return 'TypeScript declaration'
    if (name.endsWith('.tsbuildinfo')) return 'TypeScript build cache'
    if (name.endsWith('.pdb') || name.endsWith('.iobj') || name.endsWith('.ipdb')) return 'debug symbols'
    if (/\.(?:md|markdown)$/iu.test(name) && !name.endsWith('.mq.md') && !/^(?:LICENSE|NOTICE)/iu.test(name)) {
      return 'markdown docs'
    }
    if (/^(?:CHANGELOG|HISTORY|AUTHORS|CONTRIBUTING|Makefile|\.npmignore|\.eslintrc.*|\.prettierrc.*|tsconfig.*\.json)$/iu.test(name)) {
      return 'dev metadata'
    }
  }

  // Strip top-level test, doc, example, and benchmark directories (never strip
  // nested runtime code directories like yaml/dist/doc/).
  if (['test', 'tests', '__tests__', 'docs', 'doc', 'example', 'examples', 'benchmark', 'benchmarks', 'fixtures', 'coverage', '.vscode'].includes(parts[0] ?? '')) {
    return 'top-level tests/docs/examples'
  }
  if (parts.some(p => ['tests', '__tests__', 'coverage'].includes(p))) {
    return 'nested tests'
  }

  // Strip source trees from prebuilt `@deepseek-ai/*` workspace packages
  // (their runtime entrypoints live in `lib/**/*.js`, `dist/`, `locale/`,
  // `presets/`, and `*.yml`; `*.d.ts` and `*.map` inside `lib/types/` are
  // already stripped by the extension rules above while keeping runtime `.js`).
  if (!isMarqdoPkg && pkgName.startsWith('@deepseek-ai/')) {
    if (parts[0] === 'src') return 'workspace source dir'
  }

  // Strip unused source directories from compiled external packages.
  if (!isMarqdoPkg && !pkgName.startsWith('@deepseek-ai/') && parts[0] === 'src' && !manifestUsesDir(manifest, 'src')) {
    return 'unused source dir'
  }

  // Platform-specific native binary & compiler-output pruning.
  if (pkgName === 'node-pty') {
    if (target.platform !== 'win32' && (norm === 'third_party/conpty' || norm.startsWith('third_party/conpty/'))) {
      return 'node-pty Windows ConPTY sources'
    }
    if (norm.startsWith('prebuilds/')) {
      const plat = parts[1]
      if (plat !== undefined && plat !== `${target.platform}-${target.arch}`) {
        return 'node-pty foreign platform prebuild'
      }
    }
  }
  if (pkgName === 'fs-ext') {
    if (/^build\/(?:Release|Debug)\/(?:obj(?:\/|$)|fs_ext\.(?:exp|lib|pdb|iobj|ipdb)$)/u.test(norm)) {
      return 'fs-ext compiler output'
    }
    if (/^build\/(?:binding\.sln|config\.gypi|fs_ext\.vcxproj(?:\.filters)?)$/u.test(norm)) {
      return 'fs-ext build config'
    }
  }
  if (pkgName === '@deepseek-ai/libreoffice-kit') {
    if (norm === 'frame-forwarding' || norm.startsWith('frame-forwarding/')) {
      return 'libreoffice-kit desktop frame-forwarding'
    }
  }
  if (pkgName.startsWith('@koromix/koffi-') && (name.endsWith('.lib') || name.endsWith('.a'))) {
    return 'koffi static/import library'
  }
  if (pkgName === 'koffi' && norm.startsWith('build/koffi/')) {
    const plat = parts[2]
    if (plat !== undefined && plat !== `${target.platform}_${target.arch}`) {
      return 'koffi foreign platform build'
    }
  }
  if (pkgName === '@deepseek-ai/dsh-web-frontend' && (norm === 'dist/preview' || norm.startsWith('dist/preview/') || norm === 'dist/preview.html')) {
    return 'web preview bundle'
  }

  return undefined
}

function copyFilteredDir(srcDir, destDir, pkgName, target, manifest, isMarqdoPkg, relPrefix = '') {
  mkdirSync(destDir, { recursive: true })
  for (const entry of readdirSync(srcDir)) {
    if (entry === 'node_modules') continue
    const srcPath = join(srcDir, entry)
    const relPath = relPrefix ? `${relPrefix}/${entry}` : entry
    let st
    try {
      st = lstatSync(srcPath)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) {
      try {
        st = statSync(srcPath)
      } catch {
        continue
      }
    }
    const isDir = st.isDirectory()
    if (shouldExcludePackageEntry(pkgName, relPath, isDir, target, manifest, isMarqdoPkg)) {
      continue
    }
    const destPath = join(destDir, entry)
    if (isDir) {
      copyFilteredDir(srcPath, destPath, pkgName, target, manifest, isMarqdoPkg, relPath)
    } else if (st.isFile()) {
      copyFileSync(srcPath, destPath)
      if (process.platform !== 'win32' && (st.mode & 0o111) !== 0) {
        chmodSync(destPath, st.mode & 0o777)
      }
    }
  }
}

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

function resolveDependencyRealDir(depName, searchBases) {
  for (const base of searchBases) {
    const candidate = join(base, depName)
    if (existsSync(candidate)) {
      try {
        return realpathSync(candidate)
      } catch {
        return candidate
      }
    }
  }
  return null
}

function traceRuntimeClosure(repoRoot, wsPkgs, target) {
  const visitedWs = new Set()
  const extInstances = new Map() // realDir -> { name, version, dir, manifest, edges: Map<depName, depRealDir> }
  const wsExternalEdges = new Map() // wsName -> Map<depName, depRealDir>
  const extRefCounts = new Map() // extName -> Map<realDir, count>

  const bumpRef = (name, realDir) => {
    if (!extRefCounts.has(name)) extRefCounts.set(name, new Map())
    const counts = extRefCounts.get(name)
    counts.set(realDir, (counts.get(realDir) ?? 0) + 1)
  }

  const visitExternal = (realDir) => {
    if (extInstances.has(realDir)) return extInstances.get(realDir)
    const pj = join(realDir, 'package.json')
    if (!existsSync(pj)) return null
    const manifest = JSON.parse(readFileSync(pj, 'utf8'))
    const name = manifest.name
    if (typeof name !== 'string' || !name) return null
    if (isBannedPackageName(name)) return null
    if (!supportsTarget(manifest, target)) return null

    const instance = { name, version: String(manifest.version ?? '0.0.0'), dir: realDir, manifest, edges: new Map() }
    extInstances.set(realDir, instance)

    const siblingNm = name.startsWith('@') ? dirname(dirname(realDir)) : dirname(realDir)
    for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      const deps = manifest[section]
      if (!deps || typeof deps !== 'object') continue
      for (const depName of Object.keys(deps)) {
        if (isBannedPackageName(depName) || wsPkgs.has(depName)) continue
        const resolved = resolveDependencyRealDir(depName, [
          join(realDir, 'node_modules'),
          siblingNm,
          join(repoRoot, 'node_modules'),
        ])
        if (!resolved) continue
        const child = visitExternal(resolved)
        if (child) {
          instance.edges.set(depName, resolved)
          bumpRef(depName, resolved)
        }
      }
    }
    return instance
  }

  const wsQueue = [...MQDH_WORKSPACE_ROOTS]
  while (wsQueue.length > 0) {
    const wsName = wsQueue.shift()
    if (visitedWs.has(wsName)) continue
    if (isBannedPackageName(wsName)) continue
    const pkg = wsPkgs.get(wsName)
    if (!pkg) continue
    if (!supportsTarget(pkg.manifest, target)) continue
    visitedWs.add(wsName)
    const edges = new Map()
    wsExternalEdges.set(wsName, edges)

    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      const deps = pkg.manifest[section]
      if (!deps || typeof deps !== 'object') continue
      for (const depName of Object.keys(deps)) {
        if (isBannedPackageName(depName)) continue
        if (wsPkgs.has(depName)) {
          if (!visitedWs.has(depName)) wsQueue.push(depName)
        } else {
          const resolved = resolveDependencyRealDir(depName, [
            join(pkg.dir, 'node_modules'),
            join(repoRoot, 'node_modules'),
          ])
          if (!resolved) continue
          const child = visitExternal(resolved)
          if (child) {
            edges.set(depName, resolved)
            bumpRef(depName, resolved)
          }
        }
      }
    }
  }

  // Include direct external dependencies of apps/cli/lib/*.js.
  const cliEdges = new Map()
  for (const depName of CLI_DIRECT_EXTERNALS) {
    const resolved = resolveDependencyRealDir(depName, [
      join(repoRoot, 'apps', 'cli', 'node_modules'),
      join(repoRoot, 'node_modules'),
    ])
    if (!resolved) {
      throw new Error(`stage-runtime: missing required CLI dependency ${depName}`)
    }
    const child = visitExternal(resolved)
    if (child) {
      cliEdges.set(depName, resolved)
      bumpRef(depName, resolved)
    }
  }
  wsExternalEdges.set('@deepseek-ai/dsh', cliEdges)

  // Choose the primary hoisted realDir per external package name (most referenced).
  const hoisted = new Map() // extName -> realDir
  for (const [extName, counts] of extRefCounts) {
    let bestDir = null
    let bestCount = -1
    for (const [dir, count] of counts) {
      if (count > bestCount) {
        bestCount = count
        bestDir = dir
      }
    }
    if (bestDir) hoisted.set(extName, bestDir)
  }

  return { visitedWs, extInstances, wsExternalEdges, hoisted }
}

function materializeAppTree(repoRoot, appDir, target, sourceSha, includePortableLauncher) {
  const wsPkgs = scanWorkspacePackages(repoRoot)
  const { visitedWs, extInstances, wsExternalEdges, hoisted } = traceRuntimeClosure(repoRoot, wsPkgs, target)

  mkdirSync(appDir, { recursive: true })
  writeFileSync(join(appDir, 'SOURCE_SHA'), `${sourceSha}\n`)
  writeFileSync(join(appDir, 'package.json'), `${JSON.stringify({
    name: 'mqdh-runtime-tree',
    private: true,
    type: 'module',
  }, null, 2)}\n`)

  // 1. Launcher scripts.
  mkdirSync(join(appDir, 'scripts'), { recursive: true })
  copyFileSync(join(repoRoot, 'scripts', 'mqdh.mjs'), join(appDir, 'scripts', 'mqdh.mjs'))
  if (process.platform !== 'win32') chmodSync(join(appDir, 'scripts', 'mqdh.mjs'), 0o755)
  if (includePortableLauncher) {
    copyFileSync(join(repoRoot, 'scripts', 'install.sh'), join(appDir, 'install.sh'))
    if (process.platform !== 'win32') chmodSync(join(appDir, 'install.sh'), 0o755)
  }

  // 2. Compiled CLI launcher (apps/cli/lib/*.js + trimmed package.json with
  //    exact runtime dependencies so Cordis plugin loader resolves every bundle).
  const cliDest = join(appDir, 'apps', 'cli')
  mkdirSync(join(cliDest, 'lib'), { recursive: true })
  const cliManifest = JSON.parse(readFileSync(join(repoRoot, 'apps', 'cli', 'package.json'), 'utf8'))
  const cliRuntimeDeps = {}
  for (const wsName of [...visitedWs].sort()) {
    const pkg = wsPkgs.get(wsName)
    if (pkg) cliRuntimeDeps[wsName] = pkg.manifest.version ?? '0.0.0'
  }
  for (const extName of CLI_DIRECT_EXTERNALS) {
    const realDir = hoisted.get(extName)
    const inst = realDir ? extInstances.get(realDir) : undefined
    if (inst) cliRuntimeDeps[extName] = inst.version
  }
  writeFileSync(join(cliDest, 'package.json'), `${JSON.stringify({
    name: cliManifest.name,
    version: cliManifest.version,
    type: 'module',
    bin: cliManifest.bin,
    exports: cliManifest.exports,
    license: cliManifest.license,
    dependencies: cliRuntimeDeps,
  }, null, 2)}\n`)
  for (const file of readdirSync(join(repoRoot, 'apps', 'cli', 'lib'))) {
    if (file.endsWith('.js')) {
      copyFileSync(join(repoRoot, 'apps', 'cli', 'lib', file), join(cliDest, 'lib', file))
    }
  }

  // 3. @marqdo/* product packages under packages/marqdo/ (referenced by scripts/mqdh.mjs).
  for (const sub of ['bundle', 'harness', 'ui']) {
    const src = join(repoRoot, 'packages', 'marqdo', sub)
    const manifest = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'))
    const dest = join(appDir, 'packages', 'marqdo', sub)
    copyFilteredDir(src, dest, manifest.name, target, manifest, true)
  }

  // 4. Materialize selected workspace packages into node_modules/ (symlink-free).
  const rootNm = join(appDir, 'node_modules')
  mkdirSync(rootNm, { recursive: true })
  for (const wsName of visitedWs) {
    const pkg = wsPkgs.get(wsName)
    if (!pkg) continue
    const isMarqdoPkg = wsName.startsWith('@marqdo/')
    const dest = join(rootNm, ...wsName.split('/'))
    copyFilteredDir(pkg.dir, dest, wsName, target, pkg.manifest, isMarqdoPkg)
  }

  // 5. Materialize hoisted external packages into node_modules/ (symlink-free).
  for (const [extName, realDir] of hoisted) {
    const instance = extInstances.get(realDir)
    if (!instance) continue
    const dest = join(rootNm, ...extName.split('/'))
    copyFilteredDir(instance.dir, dest, extName, target, instance.manifest, false)
  }

  // 6. Materialize non-hoisted (nested) multi-version externals where required.
  const copyNested = (parentDest, edges) => {
    for (const [depName, depRealDir] of edges) {
      if (hoisted.get(depName) === depRealDir) continue
      const instance = extInstances.get(depRealDir)
      if (!instance) continue
      const nestedDest = join(parentDest, 'node_modules', ...depName.split('/'))
      if (!existsSync(nestedDest)) {
        copyFilteredDir(instance.dir, nestedDest, depName, target, instance.manifest, false)
        copyNested(nestedDest, instance.edges)
      }
    }
  }
  for (const [extName, realDir] of hoisted) {
    const instance = extInstances.get(realDir)
    if (!instance) continue
    copyNested(join(rootNm, ...extName.split('/')), instance.edges)
  }
  for (const [wsName, edges] of wsExternalEdges) {
    if (wsName === '@deepseek-ai/dsh') {
      copyNested(cliDest, edges)
    } else if (visitedWs.has(wsName)) {
      copyNested(join(rootNm, ...wsName.split('/')), edges)
    }
  }

  // 7. Validate required runtime entrypoints exist in the staged tree.
  const requiredFiles = [
    'SOURCE_SHA',
    'scripts/mqdh.mjs',
    'apps/cli/lib/bin.js',
    'packages/marqdo/harness/package.json',
    'packages/marqdo/bundle/cordis.patch.yml',
    'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html',
    'node_modules/@deepseek-ai/dsh-base/cordis.patch.yml',
    'node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml',
    'node_modules/@deepseek-ai/dsh-tools/package.json',
  ]
  for (const rel of requiredFiles) {
    if (!existsSync(join(appDir, rel))) {
      throw new Error(`stage-runtime: staged app tree missing required file: ${rel}`)
    }
  }

  return {
    workspacePackages: visitedWs.size,
    externalPackages: extInstances.size,
    hoistedExternals: hoisted.size,
  }
}

function materializeNodeLayer(nodeDir, nodeBinary, target) {
  mkdirSync(nodeDir, { recursive: true })
  const nodeName = target.platform === 'win32' ? 'node.exe' : 'node'
  const destBin = join(nodeDir, nodeName)
  copyFileSync(realpathSync(nodeBinary), destBin)
  if (target.platform !== 'win32') chmodSync(destBin, 0o755)
  const versionRaw = execFileSync(destBin, ['--version'], { encoding: 'utf8' }).trim()
  writeFileSync(join(nodeDir, 'VERSION'), `${versionRaw}\n`)
  return { nodeVersion: versionRaw.replace(/^v/, ''), nodeBinary: destBin }
}

function tarBin() {
  return process.platform === 'win32' ? 'tar.exe' : 'tar'
}

let cachedIsGnuTar
function isGnuTar() {
  if (cachedIsGnuTar !== undefined) return cachedIsGnuTar
  try {
    const out = execFileSync(tarBin(), ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    cachedIsGnuTar = /gnu tar/iu.test(out)
  } catch {
    cachedIsGnuTar = false
  }
  return cachedIsGnuTar
}

function tarPrefixArgs() {
  return process.platform === 'win32' && isGnuTar() ? ['--force-local'] : []
}

function createArchive(stageParent, topEntryName, outPath, format) {
  mkdirSync(dirname(outPath), { recursive: true })
  const flags = format === 'xz' ? ['-cJf'] : ['-czf']
  const args = tarPrefixArgs()
  const tarTarget = process.platform === 'win32' ? outPath.replaceAll('\\', '/') : outPath
  const stageArg = process.platform === 'win32' ? stageParent.replaceAll('\\', '/') : stageParent
  const env = { ...process.env }
  if (format === 'xz') {
    // Use balanced preset -6 with multi-threading when available.
    env.XZ_OPT = env.XZ_OPT ?? '-6 -T0'
  }
  execFileSync(tarBin(), [...args, ...flags, tarTarget, '-C', stageArg, topEntryName], {
    stdio: 'inherit',
    env,
  })
  const bytes = statSync(outPath).size
  const sha256 = createHash('sha256').update(readFileSync(outPath)).digest('hex')
  return { path: outPath, bytes, sha256 }
}

function defaultTarget() {
  if (process.platform === 'win32') return 'x86_64-pc-windows-msvc'
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
  return process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu'
}

function resolveSourceSha() {
  const fromEnv = process.env.MQDH_SOURCE_SHA?.trim()
  if (fromEnv && /^[0-9a-f]{40}$/.test(fromEnv)) return fromEnv
  const sha = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`stage-runtime: invalid source SHA ${sha}`)
  return sha
}

function supportsTarXz(targetPlatform) {
  // Windows' built-in System32\tar.exe (bsdtar on Windows 10 / Server 2022)
  // supports .tar.gz via built-in zlib but can lack liblzma and hang on .tar.xz
  // even when Git Bash's GNU tar on a CI runner succeeds. Default Windows to gz.
  if (targetPlatform === 'win32' || process.platform === 'win32') {
    return false
  }
  const probe = mkdtempSync(join(tmpdir(), 'mqdh-xz-probe-'))
  try {
    writeFileSync(join(probe, 'p.txt'), 'ok\n')
    const out = join(probe, 'p.tar.xz')
    const pfx = tarPrefixArgs()
    const outArg = process.platform === 'win32' ? out.replaceAll('\\', '/') : out
    const probeArg = process.platform === 'win32' ? probe.replaceAll('\\', '/') : probe
    execFileSync(tarBin(), [...pfx, '-cJf', outArg, '-C', probeArg, 'p.txt'], { stdio: 'ignore' })
    const extract = join(probe, 'out')
    mkdirSync(extract)
    const extArg = process.platform === 'win32' ? extract.replaceAll('\\', '/') : extract
    execFileSync(tarBin(), [...pfx, '-xf', outArg, '-C', extArg], { stdio: 'ignore' })
    return existsSync(join(extract, 'p.txt'))
  } catch {
    return false
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      out: { type: 'string' },
      mode: { type: 'string', default: 'layered' },
      format: { type: 'string', default: 'auto' },
      'app-out': { type: 'string' },
      'node-out': { type: 'string' },
      'combined-out': { type: 'string' },
      'node-binary': { type: 'string' },
      'bundle-node': { type: 'string', default: '1' },
      'source-sha': { type: 'string' },
    },
    allowPositionals: false,
  })

  const targetTriple = values.target ?? defaultTarget()
  const target = targetToPlatformArch(targetTriple)
  const format = values.format === 'gz'
    ? 'gz'
    : values.format === 'xz'
      ? 'xz'
      : (supportsTarXz(target.platform) ? 'xz' : 'gz')
  const ext = format === 'xz' ? 'tar.xz' : 'tar.gz'
  const mode = values.mode
  if (!['layered', 'combined', 'both'].includes(mode)) {
    throw new Error(`stage-runtime: --mode must be layered|combined|both, got ${mode}`)
  }

  const outDir = resolve(REPO_ROOT, values.out ?? process.env.MARQDO_CI_OUT ?? '.ci')
  mkdirSync(outDir, { recursive: true })
  const harnessManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'packages', 'marqdo', 'harness', 'package.json'), 'utf8'))
  const version = harnessManifest.version
  const sourceSha = values['source-sha'] ?? resolveSourceSha()
  const nodeBin = values['node-binary'] ?? process.execPath
  const bundleNode = values['bundle-node'] !== '0'

  if (!existsSync(join(REPO_ROOT, 'apps', 'cli', 'lib', 'bin.js'))) {
    throw new Error('stage-runtime: apps/cli/lib/bin.js missing; run pnpm run build:artifacts first')
  }
  if (!existsSync(join(REPO_ROOT, 'apps', 'web', 'dist', 'index.html'))) {
    throw new Error('stage-runtime: apps/web/dist/index.html missing; run pnpm run build:artifacts first')
  }

  const workParent = process.env.MQDH_PACKAGE_WORK ?? tmpdir()
  mkdirSync(workParent, { recursive: true })
  const workRoot = mkdtempSync(join(workParent, 'mqdh-stage-'))
  try {
    const report = {
      schema: 'marqdo.mqdh.runtime-stage',
      schema_version: 1,
      version,
      target: targetTriple,
      format,
      mode,
      source_sha: sourceSha,
    }

    if (mode === 'layered' || mode === 'both') {
      const appStage = join(workRoot, 'layered-app')
      const appTree = join(appStage, 'mqdh-app')
      const stats = materializeAppTree(REPO_ROOT, appTree, target, sourceSha, false)
      const appArchivePath = values['app-out']
        ? resolve(values['app-out'])
        : join(outDir, `mqdh-app-${version}-${targetTriple}.${ext}`)
      const appArc = createArchive(appStage, 'mqdh-app', appArchivePath, format)

      const nodeStage = join(workRoot, 'layered-node')
      const nodeTree = join(nodeStage, 'mqdh-node')
      const { nodeVersion } = materializeNodeLayer(nodeTree, nodeBin, target)
      const nodeArchivePath = values['node-out']
        ? resolve(values['node-out'])
        : join(outDir, `mqdh-node-${nodeVersion}-${targetTriple}.${ext}`)
      const nodeArc = createArchive(nodeStage, 'mqdh-node', nodeArchivePath, format)

      report.stats = stats
      report.nodeVersion = nodeVersion
      report.app = appArc
      report.node = nodeArc
      report.layeredTotalBytes = appArc.bytes + nodeArc.bytes
    }

    if (mode === 'combined' || mode === 'both') {
      const combinedStage = join(workRoot, 'combined')
      const dirName = `marqdo-harness-${version}-${targetTriple}`
      const combinedTree = join(combinedStage, dirName)
      const stats = materializeAppTree(REPO_ROOT, combinedTree, target, sourceSha, true)
      if (bundleNode) {
        const runtimeDir = join(combinedTree, 'runtime')
        const { nodeVersion } = materializeNodeLayer(runtimeDir, nodeBin, target)
        report.nodeVersion = nodeVersion
      }
      if (target.platform !== 'win32') {
        const launcher = [
          '#!/usr/bin/env bash',
          'set -euo pipefail',
          'here="$(cd "$(dirname "$0")" && pwd)"',
          'if [ -x "$here/runtime/node" ]; then',
          '    exec "$here/runtime/node" "$here/scripts/mqdh.mjs" "$@"',
          'fi',
          'exec node "$here/scripts/mqdh.mjs" "$@"',
          '',
        ].join('\n')
        writeFileSync(join(combinedTree, 'mqdh'), launcher, { mode: 0o755 })
      }
      const combinedArchivePath = values['combined-out']
        ? resolve(values['combined-out'])
        : join(outDir, `${dirName}.${ext}`)
      const combinedArc = createArchive(combinedStage, dirName, combinedArchivePath, format)
      report.stats = report.stats ?? stats
      report.combined = combinedArc
    }

    const reportPath = join(outDir, `runtime-stage-${targetTriple}.json`)
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } finally {
    rmSync(workRoot, { recursive: true, force: true })
  }
}

if (import.meta.main) main()
