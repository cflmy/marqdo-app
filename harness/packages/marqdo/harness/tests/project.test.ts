/** Read-only project dependency projection and public std import grouping. */

import assert from 'node:assert/strict'
import { mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { readProjectDependencies, stdImportGroups, stdImportPaths } from '../src/ecosystem/project.ts'

test('a workspace without Marqdo files is absent and is never written to', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'mqdh-project-'))
  const status = await readProjectDependencies(workspace)
  assert.equal(status.status, 'absent')
  assert.equal(status.manifest.present, false)
  assert.equal(status.lock.present, false)
  assert.deepEqual(await readdir(workspace), [])
})

test('declared and locked files are projected by digest without parsing them', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'mqdh-project-'))
  await writeFile(join(workspace, 'marqdo.yaml'), 'project:\n  name: demo\n')
  await writeFile(join(workspace, 'marqdo.lock'), 'lock_version: 4\npackages: []\n')
  const status = await readProjectDependencies(workspace)
  assert.equal(status.status, 'unverified')
  assert.equal(status.manifest.present, true)
  assert.match(status.manifest.digest ?? '', /^sha256:[0-9a-f]{64}$/)
  assert.equal(status.lock.present, true)
  assert.equal((status.lock.size ?? 0) > 0, true)
  assert.deepEqual(await readdir(workspace).then(entries => entries.sort()), ['marqdo.lock', 'marqdo.yaml'])
})

test('public std imports follow the documented std:<relative> form and keep namespaces', () => {
  const modules = ['io.mq.md', 'io/console.mq.md', 'collections/table.mq.md', 'text/utf8.mq.md']
  assert.deepEqual(stdImportPaths(modules), ['std:io', 'std:io/console', 'std:collections/table', 'std:text/utf8'])
  assert.deepEqual(stdImportGroups(modules), [
    { namespace: 'collections', imports: ['std:collections/table'] },
    { namespace: 'io', imports: ['std:io', 'std:io/console'] },
    { namespace: 'text', imports: ['std:text/utf8'] },
  ])
})
