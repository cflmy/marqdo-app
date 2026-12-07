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
//
// Layered mode also writes `runtime-mirrors-<target>.json`: the machine-readable
// list of the exact tag, asset basenames, byte lengths, SHA-256 digests and
// candidate URLs this build will publish. The descriptor is validated against
// that inventory before it is embedded, so a build cannot ship a URL whose tag,
// basename or digest differs from the released asset (marqdo-app-harness#57).
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import {
  archiveExtension,
  buildLayeredDescriptor,
  buildRuntimeMirrorInventory,
  layerArchiveName,
  layerUrls,
  releaseTag,
  validateRuntimeDescriptor,
} from './runtime-mirror-contract.mjs'

/** @returns {Promise<{sha256: string, bytes: number}>} the digest and exact size of one archive. */
async function digestFile(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  const sha256 = hash.digest('hex')
  const bytes = (await stat(filePath)).size
  return { sha256, bytes }
}

/**
 * Copy one staged archive to its immutable release basename, write its digest
 * sidecar, and resolve every candidate URL for that exact basename.
 */
async function stageArtifact(sourcePath, outDir, tag, finalName) {
  const source = resolve(sourcePath)
  const { sha256, bytes } = await digestFile(source)
  const name = finalName(sha256)
  const archive = resolve(outDir, name)
  await mkdir(outDir, { recursive: true })
  if (source !== archive) await copyFile(source, archive)
  await writeFile(`${archive}.sha256`, `${sha256}  ${name}\n`)
  const urls = layerUrls({ tag, name, bytes })
  return { archive, name, urls, sha256, bytes }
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

async function writeLayeredDependency({ appPath, nodePath, nodeVersion, target, out, manifest, tag }) {
  if (!/^[0-9]+(?:\.[0-9]+){1,2}(?:-[0-9A-Za-z.-]+)?$/.test(nodeVersion)) {
    throw new Error(`invalid --node-version: ${nodeVersion}`)
  }
  const appExt = archiveExtension(appPath)
  const nodeExt = archiveExtension(nodePath)
  const app = await stageArtifact(
    appPath,
    out,
    tag,
    sha256 => layerArchiveName({ role: 'app', version: manifest.version, target, sha256, extension: appExt }),
  )
  const node = await stageArtifact(
    nodePath,
    out,
    tag,
    sha256 => layerArchiveName({ role: 'node', nodeVersion, target, sha256, extension: nodeExt }),
  )
  const inventory = buildRuntimeMirrorInventory({
    tag,
    target,
    app: { version: manifest.version, name: app.name, bytes: app.bytes, sha256: app.sha256 },
    node: { version: nodeVersion, name: node.name, bytes: node.bytes, sha256: node.sha256 },
  })
  const descriptor = buildLayeredDescriptor(inventory)
  validateRuntimeDescriptor({ descriptor, inventory })
  await writeFile('src-tauri/runtime-dependency.json', `${JSON.stringify(descriptor)}\n`)
  await writeFile(resolve(out, `runtime-mirrors-${target}.json`), `${JSON.stringify(inventory, null, 2)}\n`)
  await writeFile(resolve(out, `runtime-dependency-${target}.txt`), `${app.archive}\n${node.archive}\n`)
  await writeFile(resolve(out, `runtime-dependency-${target}.json`), `${JSON.stringify({
    schemaVersion: 2,
    tag,
    target,
    app: { archive: app.archive, name: app.name, sha256: app.sha256, bytes: app.bytes },
    node: { version: nodeVersion, archive: node.archive, name: node.name, sha256: node.sha256, bytes: node.bytes },
    totalBytes: app.bytes + node.bytes,
  }, null, 2)}\n`)
}

async function writeSingleDependency({ archivePath, target, out, manifest, tag }) {
  const ext = archiveExtension(archivePath)
  const single = await stageArtifact(
    archivePath,
    out,
    tag,
    sha256 => `mqdh-runtime-${manifest.version}-${target}-${sha256}.${ext}`,
  )
  const descriptor = {
    url: single.urls.github,
    mirrors: [single.urls.s3, single.urls.gitee].filter(Boolean),
    sha256: single.sha256,
    bytes: single.bytes,
  }
  await writeFile('src-tauri/runtime-dependency.json', `${JSON.stringify(descriptor)}\n`)
  await writeFile(resolve(out, `runtime-dependency-${target}.txt`), `${single.archive}\n`)
}

const cli = parseCli(process.argv.slice(2))
if (!/^[a-z0-9_]+(?:-[a-z0-9_]+)+$/.test(cli.target)) {
  throw new Error(`invalid target triple: ${cli.target}`)
}
const manifest = JSON.parse(await readFile('packages/marqdo/harness/package.json', 'utf8'))
const tag = releaseTag(manifest.version)
const out = resolve(process.env.MARQDO_CI_OUT ?? '.ci')
if (cli.mode === 'layered') {
  await writeLayeredDependency({ ...cli, out, manifest, tag })
} else {
  await writeSingleDependency({ ...cli, out, manifest, tag })
}
