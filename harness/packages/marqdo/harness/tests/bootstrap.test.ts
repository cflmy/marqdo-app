/**
 * Real first-run bootstrap against the trusted release authority. Network use is
 * explicit: `MQDH_TEST_INSTALL=1` selects this test and CI provides it. It
 * proves the runtime is installed, default Tools are installed, the runtime and
 * knowledge smoke run real commands, a repeated run reuses the environment, and
 * repair rewrites derived state without touching knowledge.
 */

import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { defaultBootstrapChannel, emptyBootstrapState } from '../src/bootstrap/manager.ts'
import { writeJsonAtomic } from '../src/core/fsx.ts'
import { MdhRuntime } from '../src/runtime.ts'
import { detectPlatform } from '../src/platform/detect.ts'

const enabled = process.env.MQDH_TEST_INSTALL === '1'

test('defaultBootstrapChannel matches prerelease builds and respects MQDH_BOOTSTRAP_CHANNEL', () => {
  const previous = process.env.MQDH_BOOTSTRAP_CHANNEL
  try {
    delete process.env.MQDH_BOOTSTRAP_CHANNEL
    assert.equal(defaultBootstrapChannel('3.1.0-beta.2'), 'beta')
    assert.equal(defaultBootstrapChannel('3.1.0'), 'stable')
    process.env.MQDH_BOOTSTRAP_CHANNEL = 'stable'
    assert.equal(defaultBootstrapChannel('3.1.0-beta.2'), 'stable')
    process.env.MQDH_BOOTSTRAP_CHANNEL = 'beta'
    assert.equal(defaultBootstrapChannel('3.1.0'), 'beta')
  } finally {
    if (previous === undefined) delete process.env.MQDH_BOOTSTRAP_CHANNEL
    else process.env.MQDH_BOOTSTRAP_CHANNEL = previous
  }
})

test('maybeAutoStart respects disable flag, offline mode, and failed-state anti-loop guard', async () => {
  const prevAuto = process.env.MQDH_AUTO_BOOTSTRAP
  const prevOfflineDir = process.env.MQDH_BOOTSTRAP_OFFLINE
  const prevOfflineMode = process.env.MQDH_OFFLINE
  try {
    delete process.env.MQDH_BOOTSTRAP_OFFLINE
    delete process.env.MQDH_OFFLINE

    const root = await mkdtemp(join(tmpdir(), 'mqdh-autostart-'))
    const home = join(root, 'home')
    const runtime = await MdhRuntime.create({ home, workspace: join(root, 'workspace') })

    // 1. Explicit disable via MQDH_AUTO_BOOTSTRAP=0.
    process.env.MQDH_AUTO_BOOTSTRAP = '0'
    assert.equal(await runtime.bootstrap.maybeAutoStart(), false)
    delete process.env.MQDH_AUTO_BOOTSTRAP

    // 2. Offline mode without MQDH_BOOTSTRAP_OFFLINE never triggers network bootstrap.
    process.env.MQDH_OFFLINE = '1'
    const offlineRuntime = await MdhRuntime.create({ home: join(root, 'home-offline'), workspace: join(root, 'workspace') })
    assert.equal(offlineRuntime.network.config.offline, true)
    assert.equal(await offlineRuntime.bootstrap.maybeAutoStart(), false)
    delete process.env.MQDH_OFFLINE

    // 3. Previously failed bootstrap does not loop automatically on restart.
    await writeJsonAtomic(join(runtime.layout.config, 'bootstrap.json'), {
      ...emptyBootstrapState(),
      status: 'failed',
      phase: 'failed',
    })
    assert.equal(await runtime.bootstrap.maybeAutoStart(), false)
  } finally {
    if (prevAuto === undefined) delete process.env.MQDH_AUTO_BOOTSTRAP
    else process.env.MQDH_AUTO_BOOTSTRAP = prevAuto
    if (prevOfflineDir === undefined) delete process.env.MQDH_BOOTSTRAP_OFFLINE
    else process.env.MQDH_BOOTSTRAP_OFFLINE = prevOfflineDir
    if (prevOfflineMode === undefined) delete process.env.MQDH_OFFLINE
    else process.env.MQDH_OFFLINE = prevOfflineMode
  }
})

test('bootstrap installs and smokes a real runtime, then reuses it', { skip: enabled ? false : 'MQDH_TEST_INSTALL is not 1' }, async (t) => {
  const platform = await detectPlatform()
  if (!platform.supported) {
    // The published CLI declares glibc 2.39; a lower runtime must be refused, not
    // silently installed. CI bookworm has glibc 2.36, so the real run is skipped
    // there and remains covered on a supported host.
    t.skip(`platform unsupported: ${platform.unsupported_reason ?? platform.target}`)
    return
  }
  const root = await mkdtemp(join(tmpdir(), 'mqdh-bootstrap-'))
  const home = join(root, 'home')
  const runtime = await MdhRuntime.create({ home, workspace: join(root, 'workspace') })

  const first = await runtime.bootstrap.run()
  assert.equal(first.status, 'ready', JSON.stringify({ error: first.last_error, tools: first.tools, steps: first.steps.filter(step => step.status !== 'ok') }))
  assert.ok(first.environment)
  assert.equal(first.environment.id, (await runtime.ecosystem.current())?.id)
  assert.equal(first.tools.knowledge?.installed, true)
  assert.equal(first.tools.view?.installed, true)
  assert.equal(first.smoke?.value, '120')
  assert.match(first.smoke?.analysis_digest ?? '', /^sha256:[0-9a-f]{64}$/)
  assert.equal(first.smoke?.knowledge?.mode, 'compiled')
  assert.ok((first.smoke?.knowledge?.hits ?? 0) > 0)
  assert.equal(first.steps.every(step => step.status === 'ok'), true, JSON.stringify(first.steps))
  assert.equal(first.onboarded_at !== null, true)
  assert.ok(first.evidence?.includes('/evidence/bootstrap/'))

  const second = await runtime.bootstrap.run()
  assert.equal(second.status, 'ready')
  assert.equal(second.environment?.id, first.environment?.id)
  assert.equal(second.onboarded_at !== null, true)

  const doctor = await runtime.bootstrap.doctor()
  assert.equal(doctor.overall, 'ok', JSON.stringify(doctor.checks))
  assert.equal(doctor.runtime.installed, true)
  assert.equal(doctor.runtime.version, first.environment?.version)

  const repaired = await runtime.bootstrap.repair()
  assert.equal(repaired.status, 'repaired')
  assert.equal(repaired.environment.healthy, true)
  assert.equal(repaired.knowledge.every(item => item.ok), true)
})
