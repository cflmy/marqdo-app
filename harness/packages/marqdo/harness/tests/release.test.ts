/**
 * Release manifest contract: parsing, asset naming, compatibility and the
 * detached Ed25519 signature. No network access.
 */

import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { test } from 'node:test'

import {
  assetNameFor, canonicalJson, channelForVersion, checkCompatibility, compareVersions,
  isNewerVersion, parseAppReleaseManifest, portableZipNameFor, publicKeyId, readAppReleaseManifest,
  satisfiesRange, signAppReleaseManifest, signaturePayload, tagForVersion,
  verifyAppReleaseSignature, versionFromTag, ReleaseManifestError,
} from '../src/release/manifest.ts'
import type { AppReleaseManifest } from '../src/release/manifest.ts'

const VERSION = '0.2.0'
const TARGET = 'x86_64-unknown-linux-gnu'
const SOURCE = 'a'.repeat(40)

/** A minimal valid manifest. */
function fixture(overrides: Partial<AppReleaseManifest> = {}): AppReleaseManifest {
  const base: AppReleaseManifest = {
    schema: 'marqdo.mqdh.release',
    schema_version: 1,
    app: {
      name: 'marqdo-harness',
      command: 'mqdh',
      version: VERSION,
      source_sha: SOURCE,
      dsh_upstream_sha: 'b'.repeat(40),
      node: 'v24.22.3',
    },
    platform: { target: TARGET, os: 'linux', arch: 'x64', min_glibc: '2.39', minimum_os: null },
    channel: 'stable',
    asset: { name: assetNameFor(VERSION, TARGET), size: 1234, sha256: 'c'.repeat(64), target: TARGET },
    compatibility: { cli: '>=3.0.0-rc.6 <4.0.0', bundle: '>=0.1.0', protocols: { analysis: 'marqdo.analysis', observation: 'marqdo.observation' }, node: '>=24.0.0' },
    known_limits: [],
    published_at: '2026-11-28T00:00:00Z',
  }
  return { ...base, ...overrides }
}

const keys = generateKeyPairSync('ed25519')
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()

test('manifest parsing binds version, target and asset name', () => {
  const manifest = parseAppReleaseManifest(JSON.parse(JSON.stringify(fixture())))
  assert.equal(manifest.asset.name, `marqdo-harness-${VERSION}-${TARGET}.tar.gz`)
  assert.equal(manifest.compatibility.protocols.analysis, 'marqdo.analysis')
  assert.throws(
    () => parseAppReleaseManifest(JSON.parse(JSON.stringify(fixture({
      asset: { name: 'other.tar.gz', size: 1, sha256: 'c'.repeat(64), target: TARGET },
    })))),
    ReleaseManifestError,
  )
  const invalidProtocols: AppReleaseManifest = JSON.parse(JSON.stringify(fixture()))
  const protocols = invalidProtocols.compatibility.protocols as { analysis: string; observation: string }
  protocols.analysis = 'marqdo.analysis.v2'
  assert.throws(
    () => parseAppReleaseManifest(JSON.parse(JSON.stringify(invalidProtocols))),
    /does not implement the current marqdo.analysis/,
  )
  assert.throws(() => readAppReleaseManifest('{'), /not valid JSON/)
})

test('a Windows artifact manifest parses with no glibc floor', () => {
  const target = 'x86_64-pc-windows-msvc'
  const windows = fixture({
    platform: { target, os: 'windows', arch: 'x64', min_glibc: null, minimum_os: null },
    asset: { name: assetNameFor(VERSION, target), size: 4321, sha256: 'd'.repeat(64), target },
  })
  const parsed = parseAppReleaseManifest(JSON.parse(JSON.stringify(windows)))
  assert.equal(parsed.platform.min_glibc, null)
  assert.equal(parsed.asset.name, `marqdo-harness-${VERSION}-${target}.tar.gz`)
  const verdict = checkCompatibility(parsed, {
    target, node: 'v24.22.3', glibc: null, cliVersion: '3.0.0-rc.7',
  })
  assert.equal(verdict.compatible, true, verdict.reasons.join('; '))
})

test('detached Ed25519 signature covers the canonical payload without the signature', () => {
  const payload = fixture()
  const signed = signAppReleaseManifest(payload, privateKey, publicKey)
  const parsed = parseAppReleaseManifest(JSON.parse(JSON.stringify(signed)))
  assert.equal(parsed.signature?.algorithm, 'ed25519')
  assert.deepEqual(verifyAppReleaseSignature(parsed, publicKey), { status: 'verified', key_id: publicKeyId(publicKey) })
  // The signature is excluded from its own payload.
  assert.match(signaturePayload(parsed).toString('utf8'), /"app"/)
  assert.doesNotMatch(signaturePayload(parsed).toString('utf8'), /"signature"/)
  // Key order does not matter for canonical JSON.
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }))
  // Tampering invalidates the signature.
  const tampered = parseAppReleaseManifest(JSON.parse(JSON.stringify(signed)))
  const broken = { ...tampered, app: { ...tampered.app, version: '9.9.9' } }
  assert.throws(() => verifyAppReleaseSignature(broken, publicKey), /signature is invalid/)
  // A different trusted key is refused before verification.
  const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
  assert.throws(() => verifyAppReleaseSignature(parsed, other), /does not match/)
  assert.throws(() => verifyAppReleaseSignature(parsed), /no trusted public key/)
  assert.deepEqual(verifyAppReleaseSignature(fixture(), publicKey), { status: 'unsigned' })
})

test('versions, tags and ranges behave like the published channel', () => {
  assert.equal(compareVersions('0.2.0', '0.1.9'), 1)
  assert.equal(compareVersions('0.2.0-rc.1', '0.2.0'), -1)
  assert.equal(compareVersions('0.2.0-rc.10', '0.2.0-rc.2'), 1)
  assert.equal(isNewerVersion('0.2.0', '0.1.0'), true)
  assert.equal(tagForVersion('0.2.0'), 'mqdh-v0.2.0')
  assert.equal(versionFromTag('mqdh-v0.2.0'), '0.2.0')
  assert.equal(versionFromTag('v0.2.0'), null)
  assert.equal(channelForVersion('0.2.0'), 'stable')
  assert.equal(channelForVersion('0.2.0-rc.1'), 'beta')
  assert.equal(satisfiesRange('0.2.0', '>=0.1.0 <1.0.0'), true)
  assert.equal(satisfiesRange('1.0.0', '>=0.1.0 <1.0.0'), false)
  assert.equal(satisfiesRange('3.0.0-rc.6', '>=3.0.0-rc.5 <4.0.0'), true)
})

test('compatibility reports every mismatching dimension', () => {
  const manifest = fixture()
  assert.deepEqual(checkCompatibility(manifest, {
    target: TARGET, node: 'v24.22.3', glibc: '2.43', cliVersion: '3.0.0-rc.6',
  }), { compatible: true, reasons: [] })
  const verdict = checkCompatibility(manifest, {
    target: 'aarch64-apple-darwin', node: 'v22.0.0', glibc: null, cliVersion: '5.0.0',
  })
  assert.equal(verdict.compatible, false)
  assert.match(verdict.reasons.join('\n'), /targets/)
  assert.match(verdict.reasons.join('\n'), /Node/)
  assert.match(verdict.reasons.join('\n'), /CLI/)
})

test('the portable Windows asset uses the product-facing ZIP name', () => {
  assert.equal(portableZipNameFor('0.1.0-beta.1'), 'MQDH-0.1.0-beta.1-win-x64.zip')
})
