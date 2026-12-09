/** Active application + Node pointer validation and path containment. */

import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { installLayoutOf } from '../src/distribution/install-root.ts'
import {
  APP_CURRENT_SCHEMA, nodeLayerIdentity, parseAppCurrentPointer, readAppCurrentPointer,
  resolveAppCombination,
} from '../src/distribution/install-state.ts'

const SOURCE = 'a'.repeat(40)

async function fixture(): Promise<{
  root: string
  layout: ReturnType<typeof installLayoutOf>
  installId: string
  identity: ReturnType<typeof nodeLayerIdentity>
}> {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-state-'))
  const layout = installLayoutOf(root)
  const installId = '1.0.0-abcdef123456'
  const app = join(layout.versions, installId)
  await mkdir(join(app, 'scripts'), { recursive: true })
  await writeFile(join(app, 'scripts', 'mqdh.mjs'), '// app\n')
  const identity = nodeLayerIdentity({ version: '24.22.3', target: 'x86_64-unknown-linux-gnu', sha256: 'b'.repeat(64) })
  const layer = join(layout.node, identity.install_id)
  await mkdir(layer, { recursive: true })
  const binary = join(layer, process.platform === 'win32' ? 'node.exe' : 'node')
  await writeFile(binary, '#!/bin/sh\nexit 0\n')
  if (process.platform !== 'win32') await chmod(binary, 0o755)
  return { root, layout, installId, identity }
}

async function writePointer(layout: ReturnType<typeof installLayoutOf>, installId: string, node: unknown): Promise<void> {
  await writeFile(layout.current, `${JSON.stringify({
    schema: APP_CURRENT_SCHEMA,
    schema_version: 1,
    version: '1.0.0',
    install_id: installId,
    source_sha: SOURCE,
    node,
    plan_id: null,
    previous: null,
    previous_version: null,
    previous_node: null,
    updated_at: '2026-12-09T00:00:00.000Z',
  }, null, 2)}\n`)
}

test('resolves the committed application and Node layer', async () => {
  const { root, layout, installId, identity } = await fixture()
  try {
    await writePointer(layout, installId, identity)
    const pointer = await readAppCurrentPointer(layout)
    assert.equal(pointer?.node?.install_id, identity.install_id)
    const { combination, issue } = await resolveAppCombination(layout, pointer!)
    assert.equal(issue, null)
    assert.equal(combination?.pointer.install_id, installId)
    assert.equal(combination?.nodeBinary, join(layout.node, identity.install_id, process.platform === 'win32' ? 'node.exe' : 'node'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('falls back to the previous combination when the active tree is gone', async () => {
  const { root, layout, identity } = await fixture()
  try {
    const previous = join(layout.versions, '0.9.0-fedcba654321')
    await mkdir(join(previous, 'scripts'), { recursive: true })
    await writeFile(join(previous, 'scripts', 'mqdh.mjs'), '// previous\n')
    await writePointer(layout, '1.0.0-missing', identity)
    const raw = JSON.parse(await (await import('node:fs/promises')).readFile(layout.current, 'utf8')) as Record<string, unknown>
    await writeFile(layout.current, `${JSON.stringify({
      ...raw,
      previous: '0.9.0-fedcba654321',
      previous_version: '0.9.0',
      previous_node: identity,
    }, null, 2)}\n`)
    const pointer = await readAppCurrentPointer(layout)
    const { combination } = await resolveAppCombination(layout, pointer!)
    assert.equal(combination?.pointer.install_id, '0.9.0-fedcba654321')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects unsafe ids and pointers without a source identity', () => {
  assert.throws(() => parseAppCurrentPointer({
    schema: APP_CURRENT_SCHEMA,
    schema_version: 1,
    version: '1.0.0',
    install_id: '../escape',
    source_sha: SOURCE,
    updated_at: '2026-12-09T00:00:00.000Z',
  }), /unsafe install_id/)
  assert.throws(() => parseAppCurrentPointer({
    schema: APP_CURRENT_SCHEMA,
    schema_version: 1,
    version: '1.0.0',
    install_id: '1.0.0-abcdef123456',
    source_sha: 'nope',
    updated_at: '2026-12-09T00:00:00.000Z',
  }), /source SHA/)
  const identity = nodeLayerIdentity({ version: '24.22.3', target: 'x86_64-unknown-linux-gnu', sha256: 'b'.repeat(64) })
  assert.throws(() => parseAppCurrentPointer({
    schema: APP_CURRENT_SCHEMA,
    schema_version: 1,
    version: '1.0.0',
    install_id: '1.0.0-abcdef123456',
    source_sha: SOURCE,
    node: { ...identity, install_id: 'node-forged' },
    updated_at: '2026-12-09T00:00:00.000Z',
  }), /does not match its identity/)
})
