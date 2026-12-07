/**
 * Regression guards for Windows NSIS shortcut icon binding and Explorer cache busting (#52).
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..')

test('Windows NSIS icon asset matches brand icon and contains multi-size ICO entries', () => {
  const tauriIco = readFileSync(join(REPO_ROOT, 'src-tauri', 'icons', 'icon.ico'))
  const harnessIco = readFileSync(join(REPO_ROOT, 'packages', 'marqdo', 'harness', 'assets', 'marqdo.ico'))
  assert.equal(Buffer.compare(tauriIco, harnessIco), 0, 'src-tauri/icons/icon.ico must match marqdo.ico')

  assert.equal(tauriIco.readUInt16LE(0), 0, 'ICO reserved header must be 0')
  assert.equal(tauriIco.readUInt16LE(2), 1, 'ICO type must be 1 (icon)')
  const count = tauriIco.readUInt16LE(4)
  assert.ok(count >= 6, `expected >= 6 multi-resolution ICO entries, got ${count}`)

  const widths = new Set<number>()
  for (let i = 0; i < count; i++) {
    const rawW = tauriIco.readUInt8(6 + i * 16)
    widths.add(rawW === 0 ? 256 : rawW)
  }
  for (const required of [16, 32, 48, 256]) {
    assert.ok(widths.has(required), `icon.ico missing ${required}x${required} resolution`)
  }
})

test('NSIS hooks bind shortcuts to content-hashed icon filename matching icon.ico SHA-256', () => {
  const tauriIco = readFileSync(join(REPO_ROOT, 'src-tauri', 'icons', 'icon.ico'))
  const sha8 = createHash('sha256').update(tauriIco).digest('hex').slice(0, 8)
  const expectedName = `mqdh-icon-${sha8}.ico`

  const hooks = readFileSync(join(REPO_ROOT, 'src-tauri', 'nsis', 'hooks.nsh'), 'utf8')
  assert.match(
    hooks,
    new RegExp(`!define\\s+MQDH_ICON_FILENAME\\s+"${expectedName}"`),
    `hooks.nsh MQDH_ICON_FILENAME must match current icon.ico hash (${expectedName})`,
  )
  assert.ok(hooks.includes('!macro NSIS_HOOK_PREFINISHPAGE'), 'missing NSIS_HOOK_PREFINISHPAGE for GUI Finish-page desktop shortcut')
  assert.ok(hooks.includes('Function MqdhCreateDesktopShortcut'), 'missing MqdhCreateDesktopShortcut wrapper for GUI Finish page')
  assert.ok(
    hooks.includes('!define MUI_FINISHPAGE_SHOWREADME_FUNCTION MqdhCreateDesktopShortcut'),
    'must override MUI_FINISHPAGE_SHOWREADME_FUNCTION so GUI Finish page binds hashed .ico',
  )
  assert.ok(
    hooks.includes('WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\\${MQDH_ICON_FILENAME},0"'),
    'must bind Add/Remove Programs DisplayIcon to hashed .ico',
  )
  assert.ok(hooks.includes('!macro NSIS_HOOK_PREINSTALL'), 'missing NSIS_HOOK_PREINSTALL')
  assert.ok(hooks.includes('!macro NSIS_HOOK_POSTINSTALL'), 'missing NSIS_HOOK_POSTINSTALL')
  assert.ok(hooks.includes('!macro NSIS_HOOK_POSTUNINSTALL'), 'missing NSIS_HOOK_POSTUNINSTALL')
  assert.ok(hooks.includes('Delete "$INSTDIR\\mqdh-icon-*.ico"'), 'must clean stale hashed icons')
  assert.ok(
    hooks.includes('File "/oname=$INSTDIR\\${MQDH_ICON_FILENAME}" "${MUI_ICON}"'),
    'must source hashed icon from Tauri-resolved ${MUI_ICON} rather than relative ${__FILEDIR__}',
  )
  assert.ok(!hooks.includes('${__FILEDIR__}'), 'must not rely on ${__FILEDIR__} inside Tauri NSIS hooks')
  assert.ok(hooks.includes('"$INSTDIR\\${MQDH_ICON_FILENAME}" 0'), 'shortcuts must bind explicit hashed .ico at index 0')
  assert.ok(hooks.includes('SHChangeNotify(i 0x00002000, i 0x1005'), 'must flush SHCNE_UPDATEITEM notifications')
  assert.ok(hooks.includes('SHChangeNotify(i 0x08000000, i 0x1000'), 'must flush SHCNE_ASSOCCHANGED notification')
  assert.doesNotMatch(
    hooks,
    /IfFileExists[^\n]*\+\d+\s*\n\s*!insertmacro/,
    'never use numeric relative jumps before multi-instruction !insertmacro in NSIS',
  )

  const tauriConf = JSON.parse(readFileSync(join(REPO_ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'))
  assert.equal(tauriConf.bundle?.windows?.nsis?.installerHooks, 'nsis/hooks.nsh')
  assert.equal(tauriConf.bundle?.windows?.nsis?.installerIcon, 'icons/icon.ico')
  assert.equal(tauriConf.bundle?.windows?.nsis?.uninstallerIcon, 'icons/icon.ico')
})

test('Windows verification and build scripts enforce shortcut IconLocation, resource index, and upgrade check', () => {
  const verifyScript = readFileSync(join(REPO_ROOT, 'scripts', 'tauri', 'verify-windows-icons.ps1'), 'utf8')
  assert.ok(verifyScript.includes('ExtractIconExW'), 'verify-windows-icons.ps1 must extract icon at exact resource index')
  assert.ok(verifyScript.includes('IconLocation resource index must be 0'), 'must validate shortcut resource index')
  assert.ok(verifyScript.includes('stale shortcut icons left in install dir'), 'must verify stale icons are cleaned')

  const buildWin = readFileSync(join(REPO_ROOT, 'scripts', 'tauri', 'build-windows.ps1'), 'utf8')
  const matches = buildWin.match(/verify-windows-icons\.ps1/g) ?? []
  assert.ok(matches.length >= 2, 'build-windows.ps1 must verify icons on both fresh install and overwrite upgrade')
  assert.ok(buildWin.includes('-RequireDesktopShortcut'), 'overwrite upgrade must verify Desktop shortcut refresh')
})

test('No legacy DeepSeek whale SVG artwork remains across app, web, desktop, or UI brand files', () => {
  const checkedFiles = [
    'apps/desktop/resources/icon.svg',
    'apps/desktop/resources/icon-windows.svg',
    'apps/desktop/resources/icon-macos.svg',
    'apps/desktop/renderer/assets/welcome-brand.svg',
    'apps/web/public/favicon.svg',
    'apps/web/public/favicon-dark.svg',
    'apps/web/public/manifest.webmanifest',
    'apps/web/scripts/render-app-icons.ts',
    'packages/client/ui-primitives/src/FishLogo.tsx',
    'packages/client/ui-primitives/src/BrandWordmark.tsx',
    'website/public/favicon.svg',
    'website/public/wordmark.svg',
  ]
  const forbidden = ['48.8354', '22.9168', '23.0584', 'filter0_d_1637_371', 'DeepSeek Harness']
  for (const rel of checkedFiles) {
    const text = readFileSync(join(REPO_ROOT, rel), 'utf8')
    for (const marker of forbidden) {
      assert.ok(!text.includes(marker), `${rel} still contains legacy whale/DSH marker "${marker}"`)
    }
  }
  const trayIco = readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'resources', 'tray-windows.ico'))
  const tauriIco = readFileSync(join(REPO_ROOT, 'src-tauri', 'icons', 'icon.ico'))
  assert.equal(Buffer.compare(trayIco, tauriIco), 0, 'apps/desktop/resources/tray-windows.ico must match Marqdo icon.ico')
})
