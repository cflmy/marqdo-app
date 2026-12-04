/**
 * Real trusted-release installation. Network access is explicit:
 * `MQDH_TEST_INSTALL=1` selects this test and CI provides it. It installs the
 * public rc.5 and rc.6 CLI releases, verifies the active pointer, the adjacent
 * Bundle identity, and rollback. Evidence is printed for the release record.
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ensureMdhHome } from '../src/core/home.ts'
import { EcosystemManager } from '../src/ecosystem/manager.ts'
import { EgressClient } from '../src/network/client.ts'

const enabled = process.env.MQDH_TEST_INSTALL === '1'

test('installs two real releases and rolls back', { skip: enabled ? false : 'MQDH_TEST_INSTALL is not 1' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-install-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const manager = new EcosystemManager(layout, await EgressClient.open(layout))

  const first = await manager.install({ version: '3.0.0-rc.5' })
  assert.equal(first.environment.version, '3.0.0-rc.5')
  assert.match(first.environment.source_sha ?? '', /^[0-9a-f]{40}$/)
  assert.match(first.environment.bundle.tree_digest, /^sha256:[0-9a-f]{64}$/)
  const firstCli = await manager.cliPath()
  assert.ok(firstCli)
  assert.match((await readFile(join(layout.environments, first.environment.id, 'SOURCE_SHA'), 'utf8')).trim(), /^[0-9a-f]{40}$/)

  const second = await manager.install({ version: '3.0.0-rc.6' })
  assert.equal(second.environment.version, '3.0.0-rc.6')
  assert.equal(second.environment.previous, first.environment.id)

  const status = await manager.status()
  assert.equal(status.runtime.version, '3.0.0-rc.6')
  assert.equal(status.std.modules.length > 0, true)
  assert.equal(status.environments.length, 2)

  const rolled = await manager.rollback()
  assert.equal(rolled.active.id, first.environment.id)
  assert.equal((await manager.status()).runtime.version, '3.0.0-rc.5')

  // A bad version resolves to no candidate and must not disturb the pointer.
  await assert.rejects(manager.install({ version: '9.9.9' }), /no trusted release/)
  assert.equal((await manager.status()).runtime.version, '3.0.0-rc.5')

  const cleaned = await manager.cleanup()
  // Both the active and the rollback target stay protected.
  assert.equal(cleaned.kept.includes(first.environment.id), true)
  assert.equal(cleaned.kept.includes(second.environment.id), true)
})
