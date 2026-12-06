/** Read-only project dependency projection and public std import grouping. */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runProcess } from '../src/core/process.ts'
import { readProjectDependencies, stdImportGroups, stdImportPaths } from '../src/ecosystem/project.ts'

const cliBin = process.env.MARQDO_BIN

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

test('tampered marqdo.lock, marqdo.yaml and dependency source are rejected by the real CLI (E04)', {
  skip: cliBin ? false : 'MARQDO_BIN is not set; real CLI lock negative test is UNVERIFIED',
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'mqdh-ext-lock-neg-'))
  await mkdir(join(workspace, 'ext'), { recursive: true })
  const originalManifest = 'project:\n  name: demo-project\n  version: 0.1.0\n'
  const originalExt = '# @knowledge 演示\n\n## @exec 双倍\n\n`return n * 2`\n'
  await writeFile(join(workspace, 'marqdo.yaml'), originalManifest)
  await writeFile(join(workspace, 'ext', 'index.mq.md'), originalExt)

  const runCli = async (args: readonly string[]) => await runProcess(cliBin!, args, {
    cwd: workspace,
    limits: { timeoutMs: 30_000, maxOutputBytes: 512 * 1024 },
  })

  const added = await runCli(['add', 'demo', '--path', 'ext', '--json'])
  assert.equal(added.exitCode, 0, added.stderr)
  const locked = await runCli(['lock', '--json'])
  assert.equal(locked.exitCode, 0, locked.stderr)
  const cleanSync = await runCli(['sync', '--locked', '--json'])
  assert.equal(cleanSync.exitCode, 0, cleanSync.stderr)

  const cleanStatus = await readProjectDependencies(workspace)
  assert.equal(cleanStatus.status, 'unverified')
  assert.equal(cleanStatus.manifest.present, true)
  assert.equal(cleanStatus.lock.present, true)

  const originalLock = await readFile(join(workspace, 'marqdo.lock'), 'utf8')
  const addedManifest = await readFile(join(workspace, 'marqdo.yaml'), 'utf8')

  // 1. Tamper marqdo.lock content_digest -> CLI must refuse sync --locked.
  const tamperedLock = originalLock.replace(/content_digest:\s*[0-9a-f]{64}/, `content_digest: ${'0'.repeat(64)}`)
  assert.notEqual(tamperedLock, originalLock)
  await writeFile(join(workspace, 'marqdo.lock'), tamperedLock)
  const tamperedLockStatus = await readProjectDependencies(workspace)
  assert.notEqual(tamperedLockStatus.lock.digest, cleanStatus.lock.digest)
  const badLockSync = await runCli(['sync', '--locked', '--json'])
  assert.notEqual(badLockSync.exitCode, 0)
  assert.match(badLockSync.stderr + badLockSync.stdout, /does not match|content digest|lock/i)

  // 2. Restore lock and tamper marqdo.yaml without re-locking -> CLI must refuse sync --locked.
  await writeFile(join(workspace, 'marqdo.lock'), originalLock)
  await writeFile(join(workspace, 'marqdo.yaml'), addedManifest.replace('version: 0.1.0', 'version: 9.9.9'))
  const badManifestSync = await runCli(['sync', '--locked', '--json'])
  assert.notEqual(badManifestSync.exitCode, 0)
  assert.match(badManifestSync.stderr + badManifestSync.stdout, /root manifest changed|marqdo lock/i)

  // 3. Restore manifest and tamper ext source without re-locking -> CLI must refuse sync --locked.
  await writeFile(join(workspace, 'marqdo.yaml'), addedManifest)
  await writeFile(join(workspace, 'ext', 'index.mq.md'), `${originalExt}\n# tampered\n`)
  const badExtSync = await runCli(['sync', '--locked', '--json'])
  assert.notEqual(badExtSync.exitCode, 0)
  assert.match(badExtSync.stderr + badExtSync.stdout, /out of date|contents changed|marqdo lock/i)
})
