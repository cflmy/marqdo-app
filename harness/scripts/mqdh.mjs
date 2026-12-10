#!/usr/bin/env node
/**
 * Marqdo Harness product launcher (`mqdh`).
 *
 * Creates the application home, materialises the single `mqdh` DSH profile with
 * its bundle row, and starts the forked `dsh` launcher. It never rewrites a
 * user's existing DSH home and never resolves a floating Marqdo runtime: the
 * active environment is whatever the ecosystem manager activated.
 *
 * @module marqdo-app-harness/launcher
 */

import { access, chmod, mkdir, readFile, readlink, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const productCommands = new Set(['bootstrap', 'status', 'doctor', 'repair', 'report', 'update', 'network', 'dev', 'uninstall', 'help'])

// A packaged offline runtime pack makes first-run bootstrap usable without a
// network round trip; an explicit environment value still wins.
const bundledRuntimeDeps = join(root, 'runtime-deps')
if (!process.env.MQDH_BOOTSTRAP_OFFLINE && existsSync(bundledRuntimeDeps)) {
  process.env.MQDH_BOOTSTRAP_OFFLINE = bundledRuntimeDeps
}

/** Resolve the application home without touching the user's `~/.dsh`. */
function resolveHome() {
  const configured = process.env.MQDH_HOME?.trim()
  if (configured) return resolve(configured)
  const xdg = process.env.XDG_DATA_HOME?.trim()
  return xdg ? join(xdg, 'marqdo-harness') : join(homedir(), '.local', 'share', 'marqdo-harness')
}

/** Whether a path exists. */
async function exists(path) {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

/** Find the built `dsh` launcher, or fall back to the installed dependency. */
async function findDsh() {
  const override = process.env.MQDH_DSH_BIN?.trim()
  const candidates = [
    override,
    join(root, 'apps', 'cli', 'lib', 'bin.js'),
    join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate
  }
  throw new Error(
    'dsh launcher not found; run `pnpm install && pnpm run build` in the application checkout or set MQDH_DSH_BIN',
  )
}

/** Ensure the single product profile and its local bundle links. */
async function ensureProfile(dshHome) {
  const profileDir = join(dshHome, 'profiles', 'mqdh')
  const profileModules = join(profileDir, 'node_modules')
  const nodeModules = join(profileModules, '@marqdo')
  const deepseekModules = join(profileModules, '@deepseek-ai')
  await mkdir(nodeModules, { recursive: true, mode: 0o700 })
  await mkdir(deepseekModules, { recursive: true, mode: 0o700 })
  await mkdir(profileModules, { recursive: true, mode: 0o700 })
  await chmod(profileDir, 0o700)
  // These bundles are the product's own composition and the plugin page's Host
  // services. A stale profile that lost one of them must not leave the Plugins
  // page waiting for `pluginManager`; optional bundles (including the Wiki) keep
  // their user-selected on/off state.
  const requiredBundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@marqdo/mqdh-bundle']
  const manifest = {
    name: 'mqdh-profile',
    private: true,
    dependencies: { 'dsh-cflmy-wiki': '0.2.1' },
    dsh: {
      profile: {
        bundles: [...requiredBundles, 'dsh-cflmy-wiki'],
      },
    },
  }
  const manifestPath = join(profileDir, 'package.json')
  const current = await readFile(manifestPath, 'utf8').catch(() => '')
  // The Plugins page owns bundle selection after first start. Rewriting this
  // file on every launch would silently re-enable a bundle the user disabled.
  let existing = null
  try {
    existing = current === '' ? null : JSON.parse(current)
  } catch {
    existing = null
  }
  const validExisting = existing !== null
    && typeof existing === 'object'
    && existing.dsh?.profile !== undefined
    && Array.isArray(existing.dsh.profile.bundles)
  if (!validExisting) {
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  } else {
    const selected = existing.dsh.profile.bundles
    const optional = selected.filter(name => !requiredBundles.includes(name) && name !== 'dsh-cflmy-wiki')
    const repaired = [...requiredBundles, ...optional]
    if (selected.includes('dsh-cflmy-wiki')) repaired.push('dsh-cflmy-wiki')
    const dependencies = existing.dependencies ?? {}
    const needsRepair = requiredBundles.some(name => !selected.includes(name))
      || repaired.some((name, index) => name !== selected[index])
      || dependencies['dsh-cflmy-wiki'] === undefined
    if (needsRepair) {
      const next = {
        ...existing,
        dependencies: { ...dependencies, 'dsh-cflmy-wiki': '0.2.1' },
        dsh: { ...existing.dsh, profile: { ...existing.dsh.profile, bundles: repaired } },
      }
      await writeFile(manifestPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    }
  }
  // Bundle packages are resolved from the profile's own node_modules. Only
  // replace a link when missing or pointing to a different checkout so normal
  // startups avoid unnecessary symlink/junction churn.
  const wikiTarget = await exists(join(root, 'node_modules', 'dsh-cflmy-wiki'))
    ? join(root, 'node_modules', 'dsh-cflmy-wiki')
    : join(root, 'packages', 'marqdo', 'bundle', 'node_modules', 'dsh-cflmy-wiki')
  const schemasteryTarget = await exists(join(root, 'node_modules', '@deepseek-ai', 'schemastery'))
    ? join(root, 'node_modules', '@deepseek-ai', 'schemastery')
    : join(root, 'packages', 'marqdo', 'bundle', 'node_modules', '@deepseek-ai', 'schemastery')
  for (const [name, target, scope] of [
    ['mqdh-bundle', join(root, 'packages', 'marqdo', 'bundle'), nodeModules],
    ['mqdh-harness', join(root, 'packages', 'marqdo', 'harness'), nodeModules],
    ['mqdh-ui', join(root, 'packages', 'marqdo', 'ui'), nodeModules],
    ['dsh-cflmy-wiki', wikiTarget, profileModules],
    // The Wiki bundle imports this runtime dependency. Resolve it from the
    // profile too: Windows junctions are not guaranteed to be realpathed, so
    // resolving only from the app tree leaves the plugin unimportable.
    ['schemastery', schemasteryTarget, deepseekModules],
  ]) {
    const link = join(scope, name)
    const currentTarget = await readlink(link).catch(() => null)
    if (currentTarget !== null && resolve(dirname(link), currentTarget) === resolve(target)) {
      continue
    }
    // Junctions are the unprivileged Windows directory link; symbolic links
    // require Developer Mode or elevation there.
    const kind = process.platform === 'win32' ? 'junction' : 'dir'
    await rmdir(link).catch(() => unlink(link).catch(() => undefined))
    await symlink(target, link, kind)
  }
  return profileDir
}

/** Start the forked launcher with the application home. */
async function main() {
  const home = resolveHome()
  await mkdir(home, { recursive: true, mode: 0o700 })
  await chmod(home, 0o700)
  const dshHome = join(home, 'harness')
  await mkdir(dshHome, { recursive: true, mode: 0o700 })
  await ensureProfile(dshHome)
  const dsh = await findDsh()
  const args = [dsh, '--profile', 'mqdh', ...process.argv.slice(2)]
  const child = spawn(process.execPath, args, {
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

/** Resolve a harness subpath module, preferring precompiled lib/*.mjs over raw src/*.ts. */
async function resolveHarnessModule(compiledCandidates, sourceFallback) {
  const harnessDir = join(root, 'packages', 'marqdo', 'harness')
  for (const rel of compiledCandidates) {
    const full = join(harnessDir, rel)
    if (existsSync(full)) return full
  }
  return join(harnessDir, sourceFallback)
}

/** Product commands run without booting the DSH profile. */
async function productMain(args) {
  // The packaged tree carries the source identity used by diagnostic reports.
  const sourceSha = await readFile(join(root, 'SOURCE_SHA'), 'utf8').catch(() => '')
  if (sourceSha.trim() !== '') process.env.MQDH_SOURCE_SHA ??= sourceSha.trim()
  if (args[0] === '--version' || args[0] === '-V') {
    const versionMod = await resolveHarnessModule(['lib/version.mjs', 'lib/version.js'], 'src/version.ts')
    const { APP_VERSION } = await import(pathToFileURL(versionMod).href)
    process.stdout.write(`mqdh ${APP_VERSION}\n`)
    return 0
  }
  const cliMod = await resolveHarnessModule(['lib/cli/main.mjs', 'lib/cli/main.js', 'lib/main.mjs', 'lib/main.js'], 'src/cli/main.ts')
  const { runProductCli } = await import(pathToFileURL(cliMod).href)
  return await runProductCli(args)
}

const args = process.argv.slice(2)
if (args[0] !== undefined && (productCommands.has(args[0]) || args[0] === '--version' || args[0] === '-V')) {
  productMain(args).then(code => process.exit(code)).catch((error) => {
    process.stderr.write(`mqdh: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
} else {
  main().catch((error) => {
    process.stderr.write(`mqdh: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
