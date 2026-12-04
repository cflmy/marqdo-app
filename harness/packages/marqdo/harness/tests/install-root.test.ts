/** The platform-specific application install root. */

import assert from 'node:assert/strict'
import { homedir, platform } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { defaultInstallRoot, installLayoutOf, isSafeVersionId } from '../src/distribution/install-root.ts'

test('the default install root follows the platform convention', () => {
  if (platform() === 'win32') {
    const base = process.env.LOCALAPPDATA?.trim()
    const expected = join(base !== undefined && base !== '' ? base : join(homedir(), 'AppData', 'Local'), 'MQDH')
    assert.equal(defaultInstallRoot(), expected)
  } else {
    assert.equal(defaultInstallRoot(), join(homedir(), '.local', 'opt', 'mqdh'))
  }
})

test('the install layout keeps versions, pointer and launcher separate', () => {
  const root = resolve('mqdh-root-fixture')
  const layout = installLayoutOf(root)
  assert.equal(layout.versions, join(root, 'versions'))
  assert.equal(layout.current, join(root, 'current.json'))
  assert.equal(layout.bin, join(root, 'bin'))
  assert.equal(isSafeVersionId('0.1.0-beta.1-abcdef123456'), true)
  assert.equal(isSafeVersionId('../escape'), false)
})
