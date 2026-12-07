/**
 * Guardrail tests for slim runtime staging and the CI size/forbidden-content gate.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  isBannedPackageName,
  shouldExcludePackageEntry,
} from '../../../../scripts/tauri/stage-runtime.mjs'
import {
  verifyRuntimeArchives,
} from '../../../../scripts/tauri/verify-runtime-budget.mjs'

function makeArchive(root: string, name: string, files: Record<string, string | Buffer>): string {
  const stage = join(root, `stage-${name}`)
  const tree = join(stage, 'mqdh-app')
  for (const [rel, content] of Object.entries(files)) {
    const dest = join(tree, rel)
    mkdirSync(join(dest, '..'), { recursive: true })
    writeFileSync(dest, content)
  }
  const archive = join(root, `${name}.tar.gz`)
  execFileSync('tar', ['-czf', archive, '-C', stage, 'mqdh-app'])
  return archive
}

test('stage-runtime pruning excludes heavy/dev files while preserving runtime modules', () => {
  assert.equal(isBannedPackageName('@openai/codex'), true)
  assert.equal(isBannedPackageName('@anthropic-ai/claude-agent-sdk'), true)
  assert.equal(isBannedPackageName('@deepseek-ai/libreoffice-kit-wasm'), true)
  assert.equal(isBannedPackageName('@deepseek-ai/dsh-experimental-forge'), true)
  assert.equal(isBannedPackageName('@deepseek-ai/dsh-base'), false)
  assert.equal(isBannedPackageName('@marqdo/mqdh-harness'), false)

  const linux = { platform: 'linux', arch: 'x64' }
  // Runtime modules inside nested `dist/doc/` or `lib/types/*.js` must survive!
  assert.equal(shouldExcludePackageEntry('yaml', 'dist/doc/directives.js', false, linux, {}, false), undefined)
  assert.equal(shouldExcludePackageEntry('@deepseek-ai/dsh-typert-protocol', 'lib/types/remote-info.js', false, linux, {}, false), undefined)

  // Source maps, declarations, tests, and foreign prebuilds must be pruned.
  assert.notEqual(shouldExcludePackageEntry('yaml', 'dist/index.js.map', false, linux, {}, false), undefined)
  assert.notEqual(shouldExcludePackageEntry('yaml', 'dist/index.d.ts', false, linux, {}, false), undefined)
  assert.notEqual(shouldExcludePackageEntry('yaml', 'tests/unit.test.js', false, linux, {}, false), undefined)
  assert.notEqual(shouldExcludePackageEntry('node-pty', 'prebuilds/win32-x64/pty.node', false, linux, {}, false), undefined)
  assert.equal(shouldExcludePackageEntry('node-pty', 'prebuilds/linux-x64/pty.node', false, linux, {}, false), undefined)
  assert.notEqual(shouldExcludePackageEntry('node-pty', 'prebuilds/linux-x64/pty.pdb', false, linux, {}, false), undefined)
})

test('verify-runtime-budget passes clean archives and rejects over-budget or forbidden entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mqdh-budget-test-'))
  try {
    const clean = makeArchive(dir, 'clean', {
      'scripts/mqdh.mjs': 'export {}\n',
      'node_modules/yaml/dist/doc/directives.js': 'module.exports = {}\n',
    })
    const ok = verifyRuntimeArchives([clean], 1024 * 1024)
    assert.equal(ok.status, 'PASS')
    assert.equal(ok.overBudget, false)
    assert.equal(ok.violations.length, 0)

    // Over-budget check.
    const over = verifyRuntimeArchives([clean], 10)
    assert.equal(over.status, 'FAIL')
    assert.equal(over.overBudget, true)

    // Forbidden entries check.
    const dirty = makeArchive(dir, 'dirty', {
      'scripts/mqdh.mjs': 'export {}\n',
      'node_modules/@openai/codex/index.js': '// banned\n',
      'node_modules/@deepseek-ai/libreoffice-kit-wasm/wasm.bin': 'x',
      'node_modules/foo/lib/index.js.map': '{}',
      'node_modules/foo/lib/index.d.ts': 'export {}\n',
      'node_modules/foo/tests/a.test.js': '// test\n',
    })
    const bad = verifyRuntimeArchives([dirty], 10 * 1024 * 1024)
    assert.equal(bad.status, 'FAIL')
    assert.equal(bad.overBudget, false)
    assert.equal(bad.violations.length, 1)
    const rules = new Set(bad.violations[0]!.matches.map((m: { rule: string }) => m.rule))
    assert.ok(rules.has('openai-codex'))
    assert.ok(rules.has('libreoffice-kit-engine'))
    assert.ok(rules.has('source-map'))
    assert.ok(rules.has('dts-declaration'))
    assert.ok(rules.has('test-directory'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
