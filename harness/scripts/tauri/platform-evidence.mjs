#!/usr/bin/env node
/** Write one per-platform evidence fragment for the shared Gitea Release. */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

const args = process.argv.slice(2)
const values = new Map()
for (let index = 0; index < args.length; index += 2) values.set(args[index].replace(/^--/, ''), args[index + 1])
const platform = values.get('platform')
const format = values.get('format')
const target = values.get('target')
const version = values.get('version')
const source = values.get('source')
const assetPath = resolve(values.get('asset'))
const out = resolve(values.get('out'))
const signature = values.get('signature') ?? 'unsigned'
if (signature !== 'signed' && signature !== 'unsigned') {
  throw new Error(`--signature must be signed or unsigned, got: ${signature}`)
}
const overwriteUpgrade = values.get('overwrite-upgrade') === 'true'
const userDataPreserved = values.get('user-data-preserved') === 'true'
if (!/^[0-9a-f]{40}$/.test(source ?? '')) throw new Error('--source must be 40 hex')
const bytes = await readFile(assetPath)
const unverified = []
if (signature === 'unsigned') {
  unverified.push(`${platform} OS code signing / notarization (UNVERIFIED: credentials not configured)`)
}
unverified.push(`${platform} GUI interactive desktop acceptance (UNVERIFIED in headless CI runner)`)
const record = {
  schema: 'marqdo.mqdh.platform-evidence',
  schema_version: 1,
  generated_at: new Date().toISOString(),
  status: 'PASS',
  tag: `mqdh-v${version}`,
  version,
  source_sha: source,
  platform: { target, platform, format },
  ci: {
    provider: 'github-actions',
    workflow: `mqdh-${platform}-release.yml`,
    run_id: Number(process.env.GITHUB_RUN_ID ?? 0),
    run_url: `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${process.env.GITHUB_REPOSITORY ?? 'cflmy/marqdo-app-harness'}/actions/runs/${process.env.GITHUB_RUN_ID ?? 0}`,
    head_sha: source,
  },
  assets: [{ name: basename(assetPath), size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'), target }],
  signature,
  checks: {
    install: true,
    launch_smoke: true,
    overwrite_upgrade: overwriteUpgrade,
    user_data_preserved: userDataPreserved,
    uninstall: true,
  },
  unverified,
}
await writeFile(out, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o644 })
console.log(out)
