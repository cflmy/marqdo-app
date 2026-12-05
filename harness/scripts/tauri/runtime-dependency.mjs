// Prepare the dependency descriptor embedded in every native installer.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, copyFile, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const [archivePath, target] = process.argv.slice(2)
if (!archivePath || !/^[a-z0-9_]+(?:-[a-z0-9_]+)+$/.test(target ?? '')) {
  throw new Error('usage: runtime-dependency.mjs <staged-archive> <target>')
}
const out = resolve(process.env.MARQDO_CI_OUT ?? '.ci')
const source = resolve(archivePath)
const manifest = JSON.parse(await readFile('packages/marqdo/harness/package.json', 'utf8'))
const hash = createHash('sha256')
for await (const chunk of createReadStream(source)) hash.update(chunk)
const sha256 = hash.digest('hex')
const bytes = (await stat(source)).size
const name = `mqdh-runtime-${manifest.version}-${target}-${sha256}.tar.gz`
const archive = resolve(out, name)
await mkdir(out, { recursive: true })
if (source !== archive) await copyFile(source, archive)
await writeFile(`${archive}.sha256`, `${sha256}  ${name}\n`)
const url = `https://github.com/cflmy/marqdo-app/releases/download/mqdh-v${manifest.version}/${name}`
await writeFile('src-tauri/runtime-dependency.json', `${JSON.stringify({ url, sha256, bytes })}\n`)
await writeFile(resolve(out, `runtime-dependency-${target}.txt`), `${archive}\n`)
