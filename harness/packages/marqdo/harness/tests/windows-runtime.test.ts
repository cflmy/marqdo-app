/** Native Windows runtime identity and offline-pack parsing. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseArchiveIdentity } from '../src/bootstrap/manager.ts'
import { runtimeBinaryName } from '../src/ecosystem/manager.ts'

test('offline archive identity accepts native Windows targets', () => {
  assert.deepEqual(parseArchiveIdentity('marqdo-3.0.0-rc.7-x86_64-pc-windows-msvc.tar.gz'), {
    kind: 'cli',
    version: '3.0.0-rc.7',
    target: 'x86_64-pc-windows-msvc',
  })
  assert.deepEqual(parseArchiveIdentity('marqdo-3.0.0-rc.7-x86_64-unknown-linux-gnu.tar.gz'), {
    kind: 'cli',
    version: '3.0.0-rc.7',
    target: 'x86_64-unknown-linux-gnu',
  })
  assert.deepEqual(parseArchiveIdentity('marqdo-knowledge-0.2.0-aarch64-apple-darwin.tar.gz'), null)
  assert.equal(parseArchiveIdentity('marqdo-3.0.0-rc.7-x86_64-pc-windows-msvc.zip'), null)
})

test('runtime binary names carry the Windows executable suffix', () => {
  assert.equal(runtimeBinaryName('marqdo', 'win32'), 'marqdo.exe')
  assert.equal(runtimeBinaryName('marqdo-provider-worker', 'win32'), 'marqdo-provider-worker.exe')
  assert.equal(runtimeBinaryName('marqdo', 'linux'), 'marqdo')
  assert.equal(runtimeBinaryName('marqdo-provider-worker', 'darwin'), 'marqdo-provider-worker')
})
