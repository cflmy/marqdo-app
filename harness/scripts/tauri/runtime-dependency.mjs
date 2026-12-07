// Prepare the dependency descriptor embedded in every native installer.
//
// Supports two modes:
//   1. Layered mode (Phase 2 default):
//      node scripts/tauri/runtime-dependency.mjs \
//        --app <app-archive> --node <node-archive> --node-version <ver> --target <target>
//   2. Single-archive mode (backward compatible):
//      node scripts/tauri/runtime-dependency.mjs <staged-archive> <target>
//
// Every descriptor embeds the primary GitHub Releases URL plus trusted mirrors
// (official S3 domestic mirror and Gitee Releases when <= 100 MiB). All mirrors
// share the exact same SHA-256 and byte length enforced by src-tauri/src/runtime.rs.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

const GITEE_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024
const GITHUB_RELEASE_PREFIX = 'https://github.com/cflmy/marqdo-app/releases/download'
const GITEE_RELEASE_PREFIX = 'https://gitee.com/cflmy/marqdo-app/releases/download'
const S3_RELEASE_PREFIX = 'https://s3.cflmy.cn/marqdo/releases/mqdh'

function archiveExtension(filePath) {
  const name = basename(filePath)
  if (name.endsWith('.tar.xz')) return 'tar.xz'
  if (name.endsWith('.tar.zst')) return 'tar.zst'
  if (name.endsWith('.tar.gz') || name.endsWith('.tgz')) return 'tar.gz'
  if (name.endsWith('.tar')) return 'tar'
  return 'tar.gz'
}

async function digestFile(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  const sha256 = hash.digest('hex')
  const bytes = (await stat(filePath)).size
  return { sha256, bytes }
}

function buildUrls(tag, name, bytes) {
  const url = `${GITHUB_RELEASE_PREFIX}/${tag}/${name}`
  const mirrors = [`${S3_RELEASE_PREFIX}/${tag}/${name}`]
  if (bytes <= GITEE_MAX_ATTACHMENT_BYTES) {
    mirrors.push(`${GITEE_RELEASE_PREFIX}/${tag}/${name}`)
  }
  return { url, mirrors }
}

async function stageArtifact(sourcePath, outDir, finalName, tag) {
  const source = resolve(sourcePath)
  const { sha256, bytes } = await digestFile(source)
  const name = finalName(sha256)
  const archive = resolve(outDir, name)
  await mkdir(outDir, { recursive: true })
  if (source !== archive) await copyFile(source, archive)
  await writeFile(`${archive}.sha256`, `${sha256}  ${name}\n`)
  const { url, mirrors } = buildUrls(tag, name, bytes)
  return { archive, name, url, mirrors, sha256, bytes }
}

function parseCli(argv) {
  if (argv[0]?.startsWith('--')) {
    const parsed = {}
    for (let index = 0; index < argv.length; index += 2) {
      const flag = argv[index]
      const value = argv[index + 1]
      if (!flag?.startsWith('--') || value === undefined || value.startsWith('--')) {
        throw new Error('usage: runtime-dependency.mjs --app <path> --node <path> --node-version <ver> --target <target>')
      }
      parsed[flag.slice(2)] = value
    }
    if (!parsed.app || !parsed.node || !parsed['node-version'] || !parsed.target) {
      throw new Error('usage: runtime-dependency.mjs --app <path> --node <path> --node-version <ver> --target <target>')
    }
    return {
      mode: 'layered',
      appPath: parsed.app,
      nodePath: parsed.node,
      nodeVersion: parsed['node-version'].replace(/^v/, ''),
      target: parsed.target,
    }
  }
  const [archivePath, target] = argv
  if (!archivePath || !target) {
    throw new Error('usage: runtime-dependency.mjs <staged-archive> <target>')
  }
  return { mode: 'single', archivePath, target }
}

const cli = parseCli(process.argv.slice(2))
if (!/^[a-z0-9_]+(?:-[a-z0-9_]+)+$/.test(cli.target)) {
  throw new Error(`invalid target triple: ${cli.target}`)
}

const out = resolve(process.env.MARQDO_CI_OUT ?? '.ci')
const manifest = JSON.parse(await readFile('packages/marqdo/harness/package.json', 'utf8'))
const tag = `mqdh-v${manifest.version}`

if (cli.mode === 'layered') {
  if (!/^[0-9]+(?:\.[0-9]+){1,2}(?:-[0-9A-Za-z.-]+)?$/.test(cli.nodeVersion)) {
    throw new Error(`invalid --node-version: ${cli.nodeVersion}`)
  }
  const appExt = archiveExtension(cli.appPath)
  const nodeExt = archiveExtension(cli.nodePath)
  const app = await stageArtifact(
    cli.appPath,
    out,
    sha256 => `mqdh-app-${manifest.version}-${cli.target}-${sha256}.${appExt}`,
    tag,
  )
  const node = await stageArtifact(
    cli.nodePath,
    out,
    sha256 => `mqdh-node-${cli.nodeVersion}-${cli.target}-${sha256}.${nodeExt}`,
    tag,
  )
  const descriptor = {
    schemaVersion: 2,
    url: app.url,
    mirrors: app.mirrors,
    sha256: app.sha256,
    bytes: app.bytes,
    node: {
      version: cli.nodeVersion,
      url: node.url,
      mirrors: node.mirrors,
      sha256: node.sha256,
      bytes: node.bytes,
    },
  }
  await writeFile('src-tauri/runtime-dependency.json', `${JSON.stringify(descriptor)}\n`)
  await writeFile(resolve(out, `runtime-dependency-${cli.target}.txt`), `${app.archive}\n${node.archive}\n`)
  await writeFile(resolve(out, `runtime-dependency-${cli.target}.json`), `${JSON.stringify({
    schemaVersion: 2,
    target: cli.target,
    app: { archive: app.archive, name: app.name, sha256: app.sha256, bytes: app.bytes },
    node: { version: cli.nodeVersion, archive: node.archive, name: node.name, sha256: node.sha256, bytes: node.bytes },
    totalBytes: app.bytes + node.bytes,
  }, null, 2)}\n`)
} else {
  const ext = archiveExtension(cli.archivePath)
  const single = await stageArtifact(
    cli.archivePath,
    out,
    sha256 => `mqdh-runtime-${manifest.version}-${cli.target}-${sha256}.${ext}`,
    tag,
  )
  const descriptor = {
    url: single.url,
    mirrors: single.mirrors,
    sha256: single.sha256,
    bytes: single.bytes,
  }
  await writeFile('src-tauri/runtime-dependency.json', `${JSON.stringify(descriptor)}\n`)
  await writeFile(resolve(out, `runtime-dependency-${cli.target}.txt`), `${single.archive}\n`)
}
