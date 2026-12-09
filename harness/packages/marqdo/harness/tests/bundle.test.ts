/**
 * Product composition tests over the real bundle patches. They apply the same
 * patch algorithm the launcher uses, so a row that silently disappears or an
 * upstream rename fails here rather than at boot.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { loadOverlayPatches } from '../../../boot/app-boot/src/index.ts'
import { applyEntryPatches } from '@deepseek-ai/cordis-plugin-include'
import { TOOL_NAMES } from '../src/tools/index.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')

/** Resolve the wiki plugin installed as a bundle dependency. */
function wikiPackageDir(): string {
  for (const candidate of [
    join(repo, 'node_modules', 'dsh-cflmy-wiki'),
    join(repo, 'packages', 'marqdo', 'bundle', 'node_modules', 'dsh-cflmy-wiki'),
  ]) {
    try {
      if (readFileSync(join(candidate, 'package.json'), 'utf8') !== '') return candidate
    } catch {
      continue
    }
  }
  throw new Error('dsh-cflmy-wiki is not installed')
}

/** Apply the shipped bundle layers in profile order. */
function compose(): { id: string; disabled?: boolean; config?: Record<string, unknown> }[] {
  const files = [
    'packages/bundle/base/cordis.patch.yml',
    'packages/bundle/web-app/cordis.patch.yml',
    'packages/bundle/web-app/presets/standard.patch.yml',
    'packages/bundle/web-app/presets/ptc.patch.yml',
    'packages/bundle/web-app/presets/minimal.patch.yml',
    'packages/bundle/web-app/presets/cordis.patch.yml',
    'packages/marqdo/bundle/cordis.patch.yml',
  ]
  let tree: unknown[] = []
  for (const relative of files) {
    const patches = loadOverlayPatches('test', join(repo, relative))
    const result = applyEntryPatches(tree as never, patches as never, () => undefined) as { data: unknown[] }
    tree = result.data
  }
  return tree as never
}

test('the product bundle disables the Node PTC preset and arbitrary third-party plugin installation', () => {
  const rows = compose()
  const byId = new Map(rows.map(row => [row.id, row]))
  assert.equal(byId.get('preset-ptc')?.disabled, true)
  assert.notEqual(byId.get('plugin-manager')?.disabled, true)
  assert.equal(byId.get('plugin-manager')?.config?.allowPackageInstall, false)
  assert.notEqual(byId.get('ui-plugin-manager')?.disabled, true)
  assert.equal(byId.get('ui-plugin-manager')?.config?.registryProbeEnabled, false)
  assert.equal(byId.get('ui-brand-official')?.disabled, true)
  assert.ok(byId.has('mqdh-ui'))
  assert.equal(byId.get('tool-plugin-manager')?.disabled, true)
  assert.equal(byId.get('session-log-deepseek')?.disabled, true)
  assert.equal(byId.get('session-telemetry-otel')?.disabled, true)
  assert.equal(byId.get('message-feedback')?.disabled, true)
  assert.equal(byId.get('web-fetch-http')?.disabled, true)
  assert.equal(byId.get('web-search-deepseek')?.disabled, true)
  assert.equal(byId.get('ui-settings-models')?.config?.credentialOnboarding, true)
  assert.equal(byId.get('ui-settings-models')?.config?.welcomeNotice, false)
})

test('the product bundle inserts exactly the Marqdo rows and persona', () => {
  const rows = compose()
  const harness = rows.find(row => row.id === 'mqdh-harness')
  const web = rows.find(row => row.id === 'mqdh-web')
  assert.ok(harness)
  assert.ok(web)
  assert.equal(harness.config?.maxRunMs, 300000)
  const prompt = rows.find(row => row.id === 'system-prompt')
  assert.match(String(prompt?.config?.personaPrefix), /Marqdo Harness/)
  assert.equal(TOOL_NAMES.length, 11)
  assert.deepEqual([...TOOL_NAMES], [
    'marqdo_find', 'marqdo_read', 'marqdo_check', 'marqdo_program', 'marqdo_call', 'marqdo_ecosystem',
    'knowledge_search', 'marqdo_knowledge_workbench',
    'marqdo_dev_inspect', 'marqdo_dev_scaffold', 'marqdo_dev_verify',
  ])
})


test('the product profile ships the CFLMY Wiki plugin as an official, toggleable bundle', () => {
  const wiki = JSON.parse(readFileSync(join(wikiPackageDir(), 'package.json'), 'utf8')) as {
    name?: unknown
    version?: unknown
    dsh?: { bundle?: { patch?: unknown } }
  }
  assert.equal(wiki.name, 'dsh-cflmy-wiki')
  assert.match(String(wiki.version), /^0\.2\./)
  assert.equal(typeof wiki.dsh?.bundle?.patch, 'string')

  const launcher = readFileSync(join(repo, 'scripts', 'mqdh.mjs'), 'utf8')
  assert.ok(launcher.includes("'dsh-cflmy-wiki'"), 'the default profile must select the wiki bundle')
  assert.ok(launcher.includes("'dsh-cflmy-wiki': '0.2.1'"), 'the profile must declare the installed plugin')

  const rows = compose()
  const byId = new Map(rows.map(row => [row.id, row]))
  assert.equal(byId.get('plugin-manager')?.config?.allowPackageInstall, false)
  assert.notEqual(byId.get('ui-plugin-manager')?.disabled, true)
})
