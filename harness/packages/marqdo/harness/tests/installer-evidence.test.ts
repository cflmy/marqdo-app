/**
 * Three-platform Tauri installer packaging, overwrite-upgrade preservation,
 * signature metadata and evidence fragment tests (#36).
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const repoRoot = resolve(import.meta.dirname, '../../../..')

test('collect-installer.mjs records exact SHA-256, size and validated signature status', async () => {
  const work = await mkdtemp(join(tmpdir(), 'mqdh-inst-collect-'))
  try {
    const installer = join(work, 'mqdh-3.1.0-beta.2-windows-x86_64-setup.exe')
    const bytes = Buffer.from('MZ-fake-nsis-payload-for-digest-test')
    await writeFile(installer, bytes)
    const expectedSha = createHash('sha256').update(bytes).digest('hex')

    const outDir = join(work, 'out')
    execFileSync(
      process.execPath,
      [join(repoRoot, 'scripts/tauri/collect-installer.mjs'), '--installer', installer, 'nsis', 'x86_64-pc-windows-msvc', '--signature', 'unsigned'],
      { env: { ...process.env, MARQDO_CI_OUT: outDir }, stdio: 'pipe' },
    )
    const fragment = JSON.parse(await readFile(join(outDir, 'installers', 'nsis-x86_64-pc-windows-msvc.json'), 'utf8')) as Record<string, unknown>
    assert.equal(fragment.sha256, expectedSha)
    assert.equal(fragment.size, bytes.byteLength)
    assert.equal(fragment.signature, 'unsigned')
    assert.equal(fragment.format, 'nsis')
    assert.equal(fragment.target, 'x86_64-pc-windows-msvc')

    // Invalid signature values must fail loud.
    assert.throws(() => {
      execFileSync(
        process.execPath,
        [join(repoRoot, 'scripts/tauri/collect-installer.mjs'), '--installer', installer, 'nsis', 'x86_64-pc-windows-msvc', '--signature', 'bogus'],
        { env: { ...process.env, MARQDO_CI_OUT: outDir }, stdio: 'pipe' },
      )
    })
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('platform-evidence.mjs records checks and keeps unsigned platforms honestly UNVERIFIED', async () => {
  const work = await mkdtemp(join(tmpdir(), 'mqdh-inst-ev-'))
  try {
    const asset = join(work, 'mqdh-3.1.0-beta.2-macos-aarch64.dmg')
    await writeFile(asset, Buffer.from('fake-dmg-bytes'))
    const outFile = join(work, 'evidence.json')
    const sourceSha = 'a'.repeat(40)

    execFileSync(
      process.execPath,
      [
        join(repoRoot, 'scripts/tauri/platform-evidence.mjs'),
        '--platform', 'macos',
        '--format', 'dmg',
        '--target', 'aarch64-apple-darwin',
        '--version', '3.1.0-beta.2',
        '--source', sourceSha,
        '--asset', asset,
        '--signature', 'unsigned',
        '--overwrite-upgrade', 'true',
        '--user-data-preserved', 'true',
        '--out', outFile,
      ],
      { stdio: 'pipe' },
    )
    const evidence = JSON.parse(await readFile(outFile, 'utf8')) as {
      signature: string
      checks: Record<string, boolean>
      unverified: string[]
    }
    assert.equal(evidence.signature, 'unsigned')
    assert.equal(evidence.checks.install, true)
    assert.equal(evidence.checks.overwrite_upgrade, true)
    assert.equal(evidence.checks.user_data_preserved, true)
    assert.equal(evidence.checks.uninstall, true)
    assert.ok(evidence.unverified.some(item => item.includes('OS code signing / notarization')))
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('all three native platform build scripts verify overwrite upgrade and MQDH_HOME preservation', async () => {
  const linux = await readFile(join(repoRoot, 'scripts/tauri/build-linux.sh'), 'utf8')
  const macos = await readFile(join(repoRoot, 'scripts/tauri/build-macos.sh'), 'utf8')
  const windows = await readFile(join(repoRoot, 'scripts/tauri/build-windows.ps1'), 'utf8')
  const stageWin = await readFile(join(repoRoot, 'scripts/tauri/stage-tree-windows.ps1'), 'utf8')

  for (const [name, content] of [['linux', linux], ['macos', macos], ['windows', windows]] as const) {
    assert.match(content, /overwrite upgrade/i, `${name} build script must test overwrite upgrade`)
    assert.match(content, /user-sentinel\.json/, `${name} build script must verify user config preservation`)
    assert.match(content, /sentinel\.md/, `${name} build script must verify private knowledge preservation`)
    assert.match(content, /verify-runtime-budget\.mjs/, `${name} build script must enforce the runtime size/content budget`)
  }
  // Windows staging script must explicitly enforce zero reparse points.
  assert.match(stageWin, /ReparsePoint/i)
  // Windows build script must verify installer, installed binary, and shortcut icons.
  assert.match(windows, /verify-windows-icons\.ps1/)
})
