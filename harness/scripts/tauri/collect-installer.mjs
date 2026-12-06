#!/usr/bin/env node
/**
 * Record one platform installer as a CI artifact fragment.
 *
 * Native build jobs (Windows/macOS) do not share the Linux job's release
 * manifest. They write a small `.ci/installers/<format>-<target>.json` fragment
 * plus the `.sha256` sidecar; the publish job merges every fragment into the
 * single manifest/evidence contract before uploading to Gitea.
 *
 *   node scripts/tauri/collect-installer.mjs --installer <path> <format> <target>
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const formatInfo = {
  deb: { os: 'linux', arch: 'x64', minimum_os: 'Ubuntu 24.04 / Debian 12 (glibc 2.39)' },
  nsis: { os: 'windows', arch: 'x64', minimum_os: 'Windows 10 22H2 / Windows 11 x64' },
  dmg: { os: 'macos', arch: 'arm64', minimum_os: 'macOS 11' },
}

const args = process.argv.slice(2)
if (args[0] !== '--installer' || args.length < 4) {
  throw new Error('usage: --installer <path> <format> <target> [--signature signed|unsigned]')
}
const path = resolve(args[1])
const format = args[2]
const target = args[3]
let signature = 'unsigned'
for (let index = 4; index < args.length; index++) {
  if (args[index] === '--signature') {
    const value = args[index + 1]
    if (value !== 'signed' && value !== 'unsigned') {
      throw new Error(`--signature must be signed or unsigned, got: ${String(value)}`)
    }
    signature = value
    index++
    continue
  }
  throw new Error(`unknown argument: ${args[index]}`)
}
const info = formatInfo[format]
if (info === undefined) throw new Error(`unsupported installer format: ${format}`)
const bytes = await readFile(path)
const sha256 = createHash('sha256').update(bytes).digest('hex')
const size = (await stat(path)).size
const out = resolve(process.env.MARQDO_CI_OUT ?? '.ci')
const record = { name: basename(path), size, sha256, target, ...info, format, signature }
await mkdir(join(out, 'installers'), { recursive: true })
await writeFile(join(out, 'installers', `${format}-${target}.json`), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o644 })
await writeFile(join(out, `${basename(path)}.sha256`), `${sha256}  ${basename(path)}\n`, { mode: 0o644 })
process.stdout.write(`${JSON.stringify(record, null, 2)}\n`)
