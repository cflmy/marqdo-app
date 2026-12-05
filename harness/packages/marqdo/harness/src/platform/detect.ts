/**
 * Platform detection shared by bootstrap, distribution updates and `doctor`.
 *
 * There is exactly one platform table in the product. A target triple is
 * derived from the running Node runtime; support is decided against the
 * published matrix, not inferred from the developer machine. Unsupported
 * platforms are reported as such instead of silently attempting a package the
 * release does not publish.
 *
 * @module @marqdo/mqdh-harness/platform/detect
 */

import { constants } from 'node:fs'
import { access, statfs } from 'node:fs/promises'
import { arch, platform, release } from 'node:os'
import { delimiter, join } from 'node:path'

/** Target triples this release actually publishes an artifact for. */
export const PUBLISHED_TARGETS = ['x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc', 'aarch64-apple-darwin'] as const

/** Minimum glibc for the published Linux target (matches the CLI release). */
export const MINIMUM_GLIBC = '2.39'

/** Minimum Node major the application runtime requires. */
export const MINIMUM_NODE_MAJOR = 24

/** Free space bootstrap refuses to start below (archive + extracted runtime). */
export const MINIMUM_BOOTSTRAP_DISK_BYTES = 512 * 1024 * 1024

/** C library flavor of the running Node runtime. */
export type Libc = 'glibc' | 'musl' | 'unknown'

/** One concrete platform identity. */
export interface PlatformReport {
  /** Node `process.platform`. */
  readonly platform: string
  /** Node `process.arch`. */
  readonly arch: string
  /** Rust-style target triple used in release asset names. */
  readonly target: string
  /** Whether `PUBLISHED_TARGETS` contains the target. */
  readonly published: boolean
  /** Whether bootstrap/update may proceed, with the reason when not. */
  readonly supported: boolean
  /** Why the platform is not supported (null when supported). */
  readonly unsupported_reason: string | null
  /** libc flavor. */
  readonly libc: Libc
  /** Runtime glibc version string, when detectable. */
  readonly glibc: string | null
  /** Kernel/OS release string. */
  readonly os_release: string
  /** Running Node version (`v24.x.y`). */
  readonly node: string
  /** Running Node major. */
  readonly node_major: number
  /** Free bytes on the filesystem holding the application home. */
  readonly disk_free_bytes: number | null
  /** Whether `bwrap` is available for the optional strict sandbox. */
  readonly bwrap: { readonly available: boolean; readonly path: string | null }
  /** System CA bundle the egress client can use when no override is configured. */
  readonly ca_file: string | null
  /** Minimum glibc for the published target. */
  readonly minimum_glibc: string
}

/** Map a Node platform/arch pair to the release target triple. */
export function targetTriple(
  nodePlatform: string = platform(),
  nodeArch: string = arch(),
  libc: Libc = 'unknown',
): string {
  if (nodePlatform === 'linux') {
    const machine = nodeArch === 'x64' ? 'x86_64' : nodeArch === 'arm64' ? 'aarch64' : nodeArch
    const abi = libc === 'musl' ? 'musl' : 'gnu'
    return `${machine}-unknown-linux-${abi}`
  }
  if (nodePlatform === 'darwin') {
    const machine = nodeArch === 'x64' ? 'x86_64' : nodeArch === 'arm64' ? 'aarch64' : nodeArch
    return `${machine}-apple-darwin`
  }
  if (nodePlatform === 'win32') {
    const machine = nodeArch === 'x64' ? 'x86_64' : nodeArch === 'arm64' ? 'aarch64' : nodeArch
    return `${machine}-pc-windows-msvc`
  }
  return `${nodeArch}-unknown-${nodePlatform}`
}

/** Parse a dotted numeric version into comparable parts. */
export function parseVersionParts(value: string): number[] {
  return value
    .split(/[^0-9]+/)
    .filter(part => part !== '')
    .map(part => Number.parseInt(part, 10))
    .filter(part => Number.isInteger(part) && part >= 0)
}

/** Compare two dotted versions only (prerelease suffixes are ignored here). */
export function compareVersionParts(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** Whether the running glibc satisfies the published minimum. */
export function meetsMinimumGlibc(glibc: string | null): boolean {
  if (glibc === null) return false
  return compareVersionParts(parseVersionParts(glibc), parseVersionParts(MINIMUM_GLIBC)) >= 0
}

/** Read the glibc version Node itself was linked against. */
function runtimeGlibc(): string | null {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: unknown } } | undefined
  const version = report?.header?.glibcVersionRuntime
  return typeof version === 'string' && version !== '' ? version : null
}

/** Detect Alpine/musl without spawning a shell. */
async function detectLibc(glibc: string | null): Promise<Libc> {
  if (platform() !== 'linux') return 'unknown'
  if (glibc !== null) return 'glibc'
  for (const marker of ['/etc/alpine-release', '/lib/ld-musl-x86_64.so.1', '/lib/ld-musl-aarch64.so.1']) {
    try {
      await access(marker, constants.F_OK)
      return 'musl'
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'EACCES') throw error
    }
  }
  return 'unknown'
}

/** Free bytes of the filesystem containing `path`, or null when unknown. */
export async function freeDiskBytes(path: string): Promise<number | null> {
  try {
    const stats = await statfs(path)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch (error) {
    void error
    return null
  }
}

/** Locate an executable on PATH without running it. */
async function findExecutable(name: string): Promise<string | null> {
  const search = process.env.PATH ?? ''
  for (const directory of search.split(delimiter)) {
    if (directory === '') continue
    const candidate = join(directory, name)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'EACCES') throw error
    }
  }
  return null
}

/** Candidate system CA bundles, first existing wins. */
const CA_CANDIDATES = [
  '/etc/ssl/certs/ca-certificates.crt',
  '/etc/pki/tls/certs/ca-bundle.crt',
  '/etc/ssl/cert.pem',
]

/** Find the system CA bundle, if any. */
async function findCaFile(): Promise<string | null> {
  for (const candidate of CA_CANDIDATES) {
    try {
      await access(candidate, constants.R_OK)
      return candidate
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'EACCES') throw error
    }
  }
  return null
}

/**
 * Detect the concrete platform and whether this release supports it.
 * @param homeForDisk - path used for the free-space probe (defaults to `~`).
 */
export async function detectPlatform(homeForDisk?: string): Promise<PlatformReport> {
  const glibc = platform() === 'linux' ? runtimeGlibc() : null
  const libc = await detectLibc(glibc)
  const target = targetTriple(platform(), arch(), libc)
  const published = (PUBLISHED_TARGETS as readonly string[]).includes(target)
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10)
  let unsupported: string | null = null
  if (!published) {
    unsupported = `target ${target} is not published by this release (published: ${PUBLISHED_TARGETS.join(', ')})`
  } else if (platform() === 'linux' && !meetsMinimumGlibc(glibc)) {
    unsupported = `glibc ${glibc ?? 'unknown'} is below the required ${MINIMUM_GLIBC}`
  } else if (!Number.isFinite(nodeMajor) || nodeMajor < MINIMUM_NODE_MAJOR) {
    unsupported = `Node ${process.versions.node} is below the required major ${MINIMUM_NODE_MAJOR}`
  }
  const bwrap = await findExecutable('bwrap')
  return {
    platform: platform(),
    arch: arch(),
    target,
    published,
    supported: unsupported === null,
    unsupported_reason: unsupported,
    libc,
    glibc,
    os_release: release(),
    node: process.version,
    node_major: nodeMajor,
    disk_free_bytes: await freeDiskBytes(homeForDisk ?? process.cwd()),
    bwrap: { available: bwrap !== null, path: bwrap },
    ca_file: process.env.MQDH_CA_FILE?.trim() || await findCaFile(),
    minimum_glibc: MINIMUM_GLIBC,
  }
}
