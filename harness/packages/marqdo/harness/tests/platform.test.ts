/** Platform detection and the published support matrix. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  detectPlatform, freeDiskBytes, meetsMinimumGlibc, MINIMUM_GLIBC, MINIMUM_NODE_MAJOR,
  PUBLISHED_TARGETS, targetTriple,
} from '../src/platform/detect.ts'

test('target triples map Node runtime identities to release names', () => {
  assert.equal(targetTriple('linux', 'x64', 'glibc'), 'x86_64-unknown-linux-gnu')
  assert.equal(targetTriple('linux', 'arm64', 'glibc'), 'aarch64-unknown-linux-gnu')
  assert.equal(targetTriple('linux', 'x64', 'musl'), 'x86_64-unknown-linux-musl')
  assert.equal(targetTriple('darwin', 'arm64'), 'aarch64-apple-darwin')
  assert.equal(targetTriple('darwin', 'x64'), 'x86_64-apple-darwin')
  assert.equal(targetTriple('win32', 'x64'), 'x86_64-pc-windows-msvc')
  assert.equal((PUBLISHED_TARGETS as readonly string[]).includes('x86_64-unknown-linux-gnu'), true)
  assert.equal((PUBLISHED_TARGETS as readonly string[]).includes('x86_64-pc-windows-msvc'), true)
  assert.equal((PUBLISHED_TARGETS as readonly string[]).includes('aarch64-apple-darwin'), false)
})

test('glibc comparison enforces the published minimum', () => {
  assert.equal(meetsMinimumGlibc('2.43'), true)
  assert.equal(meetsMinimumGlibc(MINIMUM_GLIBC), true)
  assert.equal(meetsMinimumGlibc('2.38'), false)
  assert.equal(meetsMinimumGlibc(null), false)
})

test('the running platform is detected from the real runtime', async () => {
  const report = await detectPlatform()
  assert.equal(report.platform, process.platform)
  assert.equal(report.node, process.version)
  assert.equal(report.node_major >= MINIMUM_NODE_MAJOR, true)
  assert.equal(typeof report.target, 'string')
  assert.equal(report.published, (PUBLISHED_TARGETS as readonly string[]).includes(report.target))
  assert.equal(report.minimum_glibc, MINIMUM_GLIBC)
  assert.equal(report.disk_free_bytes === null || report.disk_free_bytes > 0, true)
  const free = await freeDiskBytes('.')
  assert.equal(free === null || free > 0, true)
})
