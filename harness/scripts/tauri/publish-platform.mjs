#!/usr/bin/env node
/**
 * Publish one platform's artifacts to the authoritative Gitea Release.
 *
 * Each platform job is independent: it appends its own installer and evidence
 * to the same `mqdh-v<version>` Release without waiting for other platforms.
 * The Linux job also uploads the portable archive and the base manifest; native
 * jobs upload their installer, checksum and a per-platform evidence fragment.
 * Assets are immutable: an existing name is never overwritten.
 *
 *   node scripts/tauri/publish-platform.mjs --version <v> --source <sha> \
 *     --platform linux|windows|macos --asset <path> [--asset <path>...] [--publish]
 */
import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

const args = process.argv.slice(2)
const values = new Map()
const assets = []
let publish = false
for (let index = 0; index < args.length; index++) {
  const flag = args[index]
  if (flag === '--publish') { publish = true; continue }
  const value = args[index + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${flag}`)
  index++
  if (flag === '--asset') assets.push(resolve(value))
  else values.set(flag.slice(2), value)
}
const version = values.get('version')
const source = values.get('source')
const platform = values.get('platform')
if (!/^[0-9a-f]{40}$/.test(source ?? '')) throw new Error('--source must be a 40-hex commit')
if (!/^[0-9A-Za-z.-]+$/.test(version ?? '')) throw new Error('--version is invalid')
if (!['linux', 'windows', 'macos'].includes(platform ?? '')) throw new Error('--platform is invalid')
if (assets.length === 0) throw new Error('at least one --asset is required')
const tag = `mqdh-v${version}`
const api = (process.env.MQDH_GITEA_API ?? 'https://git.cflmy.cn/api/v1').replace(/\/$/, '')
const repository = process.env.MQDH_GITEA_REPOSITORY ?? 'cflmy/marqdo-app-harness'
const token = (process.env.MQDH_GITEA_TOKEN ?? '').trim()
if (publish && token === '') throw new Error('MQDH_GITEA_TOKEN is required with --publish')

const username = (process.env.MQDH_GITEA_USERNAME ?? '').trim()
const headers = { accept: 'application/json' }
if (token !== '') {
  headers.authorization = username === ''
    ? `token ${token}`
    : `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`
}
async function call(method, path, body, contentType = 'application/json') {
  const response = await fetch(`${api}/repos/${repository}${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': contentType }) },
    body,
  })
  const text = await response.text()
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status} ${text.slice(0, 300)}`)
  return text.trim() === '' ? {} : JSON.parse(text)
}

let release = await call('GET', `/releases/tags/${tag}`)
if (release === null) {
  if (!publish) { console.log(`dry-run: would create release ${tag} at ${source}`); process.exit(0) }
  release = await call('POST', '/releases', JSON.stringify({
    tag_name: tag,
    target_commitish: source,
    name: `MQDH ${version}`,
    body: [
      `MQDH ${version} — Tauri community edition.`,
      '',
      `Source (authoritative Gitea commit): \`${source}\``,
      '',
      'Each platform is built on native GitHub Actions runners from the exact',
      'Gitea source archive and appended to this single Release. Platform',
      'evidence files are named `release-evidence-<platform>.json`; the base',
      '`mqdh-release.json`/`release-evidence.json` pair is produced by the Linux',
      'portable-archive job.',
    ].join('\n'),
    draft: false,
    prerelease: version.includes('-'),
  }))
  console.log('created release', tag, release.id)
} else {
  console.log('reusing release', tag, release.id)
}

const existing = new Set((release.assets ?? []).map(asset => asset.name))
const uploads = []
for (const path of assets) {
  const name = basename(path)
  const info = await stat(path)
  if (!info.isFile() || info.size === 0) throw new Error(`missing asset: ${path}`)
  const bytes = await readFile(path)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (!/\.sha256$/.test(name)) {
    const sidecar = `${path}.sha256`
    try {
      const existingSidecar = await readFile(sidecar, 'utf8')
      if (!existingSidecar.startsWith(digest)) throw new Error(`sidecar mismatch for ${name}`)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      await writeFile(sidecar, `${digest}  ${name}\n`, { mode: 0o644 })
    }
    uploads.push(path, sidecar)
  } else {
    uploads.push(path)
  }
}
const seenUploads = new Set()
for (const path of uploads) {
  const name = basename(path)
  if (seenUploads.has(name)) continue
  seenUploads.add(name)
  const info = await stat(path)
  const bytes = await readFile(path)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (existing.has(name)) { console.log('asset exists, not overwritten:', name); continue }
  if (!publish) { console.log(`dry-run: would upload ${name} (${info.size} bytes, ${digest})`); continue }
  const form = new FormData()
  form.append('attachment', new Blob([bytes]), name)
  const response = await fetch(`${api}/repos/${repository}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { ...headers },
    body: form,
  })
  if (!response.ok) throw new Error(`upload ${name} failed: ${response.status} ${(await response.text()).slice(0, 300)}`)
  console.log('uploaded', name, info.size, digest)
}
