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

import { MdhRuntime } from '../src/runtime.ts'
import { detectPlatform } from '../src/platform/detect.ts'

const enabled = process.env.MQDH_TEST_INSTALL === '1'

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
