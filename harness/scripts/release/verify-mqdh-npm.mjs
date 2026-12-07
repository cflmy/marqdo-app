#!/usr/bin/env node
/**
 * Isolated packed-install smoke verifier for the global `mqdh` npm package.
 *
 * Installs the packed `.tgz` into a throwaway directory via `npm install`
 * (supporting npmmirror via --registry), checks that no forbidden heavy packages
 * (codex, claude-agent-sdk, libreoffice-kit-wasm, electron) were pulled in, and
 * exercises:
 *   1. `mqdh --version`
 *   2. `mqdh status --json`
 *   3. `mqdh doctor --json`
 *   4. `mqdh --dump-config`
 *   5. Optional unproxied `mqdh bootstrap --json` (--bootstrap)
 *
 * Usage:
 *   node scripts/release/verify-mqdh-npm.mjs --tarball .ci/npm/mqdh-3.1.0-beta.4.tgz [--registry https://registry.npmmirror.com] [--bootstrap]
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const FORBIDDEN_INSTALLED = [
  '@openai/codex',
  '@anthropic-ai/claude-agent-sdk',
  '@deepseek-ai/libreoffice-kit-wasm',
  'chrome-devtools-frontend',
  '@tencentcloud/tmeet',
  '@trycua/cua-driver',
  'sherpa-onnx',
  'electron',
]

function scanForbidden(nodeModulesDir) {
  const found = []
  for (const pkg of FORBIDDEN_INSTALLED) {
    if (existsSync(join(nodeModulesDir, ...pkg.split('/')))) {
      found.push(pkg)
    }
  }
  return found
}

function cleanEnv(consumerRoot, stripProxy) {
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  delete env.NODE_PATH
  delete env.npm_config_user_agent
  delete env.NPM_CONFIG_USER_AGENT
  if (stripProxy) {
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'MQDH_PROXY']) {
      delete env[key]
    }
  }
  env.MQDH_HOME = join(consumerRoot, 'mqdh-home')
  return env
}

function main() {
  const { values } = parseArgs({
    options: {
      tarball: { type: 'string' },
      registry: { type: 'string', default: process.env.MQDH_NPM_REGISTRY ?? 'https://registry.npmmirror.com' },
      bootstrap: { type: 'boolean', default: false },
      'strip-proxy': { type: 'boolean', default: true },
    },
    allowPositionals: false,
  })
  if (!values.tarball) {
    throw new Error('usage: verify-mqdh-npm.mjs --tarball <path-to-tgz> [--registry <url>] [--bootstrap]')
  }
  const tarball = resolve(values.tarball)
  if (!existsSync(tarball)) throw new Error(`tarball not found: ${tarball}`)

  const consumerRoot = mkdtempSync(join(tmpdir(), 'mqdh-npm-verify-'))
  try {
    mkdirSync(join(consumerRoot, 'mqdh-home'), { recursive: true })
    writeFileSync(join(consumerRoot, 'package.json'), `${JSON.stringify({
      name: 'mqdh-npm-consumer-smoke',
      version: '0.0.0',
      private: true,
    }, null, 2)}\n`)

    const installEnv = cleanEnv(consumerRoot, false)
    console.log(`verify-mqdh-npm: installing ${tarball} using registry ${values.registry}`)
    execFileSync('npm', [
      'install',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      '--cache', join(consumerRoot, '.npm-cache'),
      '--registry', values.registry,
      tarball,
    ], { cwd: consumerRoot, env: installEnv, stdio: 'inherit' })

    const forbidden = scanForbidden(join(consumerRoot, 'node_modules'))
    if (forbidden.length > 0) {
      throw new Error(`verify-mqdh-npm: forbidden heavy packages installed: ${forbidden.join(', ')}`)
    }
    const nestedNm = join(consumerRoot, 'node_modules', 'mqdh', 'node_modules')
    if (existsSync(nestedNm)) {
      const nestedForbidden = scanForbidden(nestedNm)
      if (nestedForbidden.length > 0) {
        throw new Error(`verify-mqdh-npm: forbidden heavy packages inside mqdh: ${nestedForbidden.join(', ')}`)
      }
    }

    const binName = process.platform === 'win32' ? 'mqdh.cmd' : 'mqdh'
    const mqdhBin = join(consumerRoot, 'node_modules', '.bin', binName)
    if (!existsSync(mqdhBin)) throw new Error(`verify-mqdh-npm: missing bin shim ${mqdhBin}`)

    const runEnv = cleanEnv(consumerRoot, values['strip-proxy'])
    const versionOut = execFileSync(mqdhBin, ['--version'], { cwd: consumerRoot, env: runEnv, encoding: 'utf8' }).trim()
    console.log(`verify-mqdh-npm: --version => ${versionOut}`)
    if (!versionOut.startsWith('mqdh ')) throw new Error(`unexpected --version output: ${versionOut}`)

    const statusOut = execFileSync(mqdhBin, ['status', '--json'], { cwd: consumerRoot, env: runEnv, encoding: 'utf8' })
    const statusJson = JSON.parse(statusOut)
    console.log(`verify-mqdh-npm: status --json => schema=${statusJson.schema} version=${statusJson.app?.version}`)

    const doctorRun = spawnSync(mqdhBin, ['doctor', '--json'], { cwd: consumerRoot, env: runEnv, encoding: 'utf8' })
    if (!doctorRun.stdout || !doctorRun.stdout.trim().startsWith('{')) {
      throw new Error(`verify-mqdh-npm: doctor --json failed without JSON output: ${doctorRun.stderr ?? ''}`)
    }
    const doctorJson = JSON.parse(doctorRun.stdout)
    console.log(`verify-mqdh-npm: doctor --json => schema=${doctorJson.schema} node=${doctorJson.platform?.node} supported=${doctorJson.platform?.supported}`)

    const dumpOut = execFileSync(mqdhBin, ['--dump-config'], { cwd: consumerRoot, env: runEnv, encoding: 'utf8' })
    if (!dumpOut.includes('mqdh-harness') || !dumpOut.includes('mqdh-web')) {
      throw new Error('verify-mqdh-npm: --dump-config missing mqdh-harness or mqdh-web')
    }
    console.log(`verify-mqdh-npm: --dump-config => OK (${dumpOut.split('\n').length} lines)`)

    if (values.bootstrap) {
      console.log('verify-mqdh-npm: running unproxied `mqdh bootstrap --json --channel beta`')
      const bootOut = execFileSync(mqdhBin, ['bootstrap', '--json', '--channel', 'beta'], {
        cwd: consumerRoot,
        env: runEnv,
        encoding: 'utf8',
        timeout: 300_000,
      })
      const bootJson = JSON.parse(bootOut)
      console.log(`verify-mqdh-npm: bootstrap => status=${bootJson.status ?? bootJson.state ?? 'ok'} runtime=${bootJson.runtime?.version ?? bootJson.version ?? 'installed'}`)
    }

    console.log('verify-mqdh-npm: PASS')
  } finally {
    rmSync(consumerRoot, { recursive: true, force: true })
  }
}

if (import.meta.main) main()
