#!/usr/bin/env node
/**
 * Merge the per-platform installer fragments into the one release manifest and
 * evidence file produced by the Linux portable-archive build.
 *
 * This runs in the protected publish job (GitHub Actions or a maintainer shell)
 * after downloading every platform's artifacts. It never creates a second
 * version table: it only extends the existing `mqdh-release.json` /
 * `release-evidence.json` `installers` list and verifies every sidecar digest.
 */
import { createHash } from 'node:crypto'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const out = resolve(process.env.MARQDO_CI_OUT ?? '.ci')
const manifestPath = join(out, 'mqdh-release.json')
const evidencePath = join(out, 'release-evidence.json')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const evidence = JSON.parse(await readFile(evidencePath, 'utf8'))
if (manifest.signature !== undefined) throw new Error('cannot merge installers after signing')

const fragments = []
try {
  for (const name of await readdir(join(out, 'installers'))) {
    if (name.endsWith('.json')) fragments.push(JSON.parse(await readFile(join(out, 'installers', name), 'utf8')))
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

const byKey = new Map()
for (const record of [...(manifest.installers ?? []), ...fragments]) {
  const key = `${record.format}:${record.target}`
  const existing = byKey.get(key)
  if (existing !== undefined) {
    if (JSON.stringify(existing) !== JSON.stringify(record)) {
      throw new Error(`conflicting installer records for ${key}`)
    }
    continue
  }
  byKey.set(key, record)
}
const installers = [...byKey.values()].sort((left, right) => `${left.target}:${left.format}`.localeCompare(`${right.target}:${right.format}`))

for (const record of installers) {
  const path = join(out, record.name)
  const bytes = await readFile(path)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if ((await stat(path)).size !== record.size || digest !== record.sha256) {
    throw new Error(`installer ${record.name} does not match its recorded bytes`)
  }
  const sidecar = await readFile(join(out, `${record.name}.sha256`), 'utf8')
  if (!sidecar.startsWith(digest)) throw new Error(`installer ${record.name} sidecar mismatch`)
}
const targets = new Set(installers.map(record => record.target))
manifest.installers = installers
manifest.platforms = [...targets].sort().map(target => ({ target }))
evidence.installers = installers
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 })
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o644 })
process.stdout.write(`${JSON.stringify({ installers: installers.map(({ name, target, format }) => ({ name, target, format })) }, null, 2)}\n`)
