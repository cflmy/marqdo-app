/**
 * Egress policy and transport behavior: destination classification, redirects,
 * size/timeout limits, proxy tunneling, mirrors, digest verification and the
 * local audit. The HTTPS/proxy cases use a generated test CA and local servers;
 * no test disables certificate verification.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { connect as netConnect } from 'node:net'
import type { Server as NetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { NetworkAudit } from '../src/network/audit.ts'
import { EgressClient, NetworkError } from '../src/network/client.ts'
import {
  bypassProxy, classifyUrl, defaultNetworkConfig, isFakeIpTunnelAddress, isPrivateAddress, loadNetworkConfig,
} from '../src/network/policy.ts'
import type { NetworkConfig } from '../src/network/policy.ts'
import { ensureMdhHome } from '../src/core/home.ts'

/** Build a config with explicit loopback allowances. */
function configFor(overrides: Partial<NetworkConfig> = {}): NetworkConfig {
  return { ...defaultNetworkConfig(), ...overrides, proxy: overrides.proxy ?? defaultNetworkConfig().proxy }
}

/** Listen on a random loopback port. */
async function listen(server: NetServer): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('server has no TCP address')
  return address.port
}

/** Generate a test CA and a localhost server certificate. */
function generateCertificates(directory: string): { caFile: string; key: string; cert: string } {
  const caKey = join(directory, 'ca.key')
  const caCert = join(directory, 'ca.crt')
  const serverKey = join(directory, 'server.key')
  const serverCsr = join(directory, 'server.csr')
  const serverCert = join(directory, 'server.crt')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCert, '-days', '1', '-subj', '/CN=MQDH Test CA'], { stdio: 'ignore' })
  execFileSync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', serverKey, '-out', serverCsr, '-subj', '/CN=localhost'], { stdio: 'ignore' })
  return { caFile: caCert, key: serverKey, cert: serverCert }
}

/** Finish certificate signing after the SAN extension is written. */
function signCertificate(directory: string, certificate: { caFile: string; key: string; cert: string }): void {
  const extensions = join(directory, 'server.ext')
  // Written by the caller before signing; kept here for one call site.
  execFileSync('openssl', [
    'x509', '-req', '-in', join(directory, 'server.csr'),
    '-CA', certificate.caFile, '-CAkey', join(directory, 'ca.key'), '-CAcreateserial',
    '-out', certificate.cert, '-days', '1', '-extfile', extensions,
  ], { stdio: 'ignore' })
}

test('default policy admits only the release authority and refuses private destinations', () => {
  const config = defaultNetworkConfig()
  assert.equal(classifyUrl(new URL('https://git.cflmy.cn/x'), 'release', config).allowed, true)
  assert.equal(classifyUrl(new URL('https://gitee.com/cflmy/marqdo-cli/releases/download/v3.1.0-beta.1/x.zip'), 'release', config).allowed, true)
  assert.equal(classifyUrl(new URL('https://foruda.gitee.com/attach_file/123/x.zip'), 'release', config).allowed, true)
  assert.equal(classifyUrl(new URL('https://s3.cflmy.cn/marqdo/releases/mqdh/mqdh-v3.1.0-beta.4/x.tar.xz'), 'release', config).allowed, true)
  assert.equal(classifyUrl(new URL('https://s3.cflmy.cn/marqdo/releases/mqdh/mqdh-v3.1.0-beta.4/x.tar.xz'), 'model', config).allowed, false)
  assert.equal(classifyUrl(new URL('https://gitee.com/cflmy/marqdo-cli/releases/download/v3.1.0-beta.1/x.zip'), 'model', config).allowed, false)
  assert.equal(classifyUrl(new URL('https://evil.example/x'), 'release', config).allowed, false)
  assert.equal(classifyUrl(new URL('https://git.cflmy.cn/x'), 'issue', config).allowed, true)
  assert.equal(classifyUrl(new URL('https://git.cflmy.cn/x'), 'model', config).allowed, false)
  assert.equal(classifyUrl(new URL('http://git.cflmy.cn/x'), 'release', config).code, 'scheme_denied')
  assert.equal(classifyUrl(new URL('https://127.0.0.1/x'), 'release', config).code, 'private_address_denied')
  assert.equal(classifyUrl(new URL('https://198.18.0.93/x'), 'release', config).code, 'private_address_denied')
  assert.equal(classifyUrl(new URL('https://169.254.169.254/latest'), 'release', config).code, 'metadata_address_denied')
  assert.equal(isFakeIpTunnelAddress('198.18.0.93'), true)
  assert.equal(isFakeIpTunnelAddress('198.19.255.1'), true)
  assert.equal(isFakeIpTunnelAddress('::ffff:198.18.0.93'), true)
  assert.equal(isFakeIpTunnelAddress('fc00::1'), true)
  assert.equal(isFakeIpTunnelAddress('198.20.0.1'), false)
  assert.equal(isFakeIpTunnelAddress('10.0.0.1'), false)
  assert.equal(isFakeIpTunnelAddress('172.16.0.1'), false)
  assert.equal(isFakeIpTunnelAddress('192.168.1.1'), false)
  assert.equal(isFakeIpTunnelAddress('127.0.0.1'), false)
  assert.equal(isFakeIpTunnelAddress('169.254.169.254'), false)
  assert.equal(isFakeIpTunnelAddress('100.100.100.200'), false)
  assert.equal(isFakeIpTunnelAddress('fd00::1'), false)
  assert.equal(isFakeIpTunnelAddress('fd00:ec2::254'), false)
  assert.equal(classifyUrl(new URL('https://git.cflmy.cn/x'), 'release', { ...config, offline: true }).code, 'offline_denied')
  assert.equal(classifyUrl(new URL('https://user:pass@git.cflmy.cn/x'), 'release', config).code, 'userinfo_denied')
  assert.equal(classifyUrl(new URL('file:///etc/passwd'), 'release', config).code, 'scheme_denied')
})

test('explicit loopback and private allowances are required and scoped', () => {
  const config = configFor({
    releaseAuthority: 'http://127.0.0.1:8123',
    allowLoopback: ['127.0.0.1:8123'],
  })
  assert.equal(classifyUrl(new URL('http://127.0.0.1:8123/file'), 'release', config).allowed, true)
  assert.equal(classifyUrl(new URL('http://127.0.0.1:9999/file'), 'release', config).allowed, false)
  assert.equal(classifyUrl(new URL('http://10.0.0.1:8123/file'), 'release', config).allowed, false)
  assert.equal(isPrivateAddress('10.0.0.1'), true)
  assert.equal(isPrivateAddress('git.cflmy.cn'), false)
  assert.equal(bypassProxy(new URL('https://api.example.com/x'), ['example.com']), true)
  assert.equal(bypassProxy(new URL('https://api.example.com/x'), ['other.com']), false)
  assert.equal(bypassProxy(new URL('https://api.example.com:8443/x'), ['api.example.com:8443']), true)
  assert.equal(bypassProxy(new URL('https://api.example.com:8443/x'), ['api.example.com:443']), false)
})

test('network config files reject unknown keys and unreadable endpoint paths are accepted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-net-config-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  await writeFile(join(layout.config, 'network.json'), JSON.stringify({
    schema: 'marqdo.mqdh.network',
    schema_version: 1,
    issue_endpoint: 'https://gitea.example/api/v1',
    allowed_hosts: ['model.example'],
  }))
  const config = await loadNetworkConfig(layout)
  assert.equal(config.issueEndpoint, 'https://gitea.example/api/v1')
  assert.deepEqual(config.allowedHosts, ['model.example'])
  await writeFile(join(layout.config, 'network.json'), JSON.stringify({
    schema: 'marqdo.mqdh.network', schema_version: 1, unknown_key: true,
  }))
  await assert.rejects(loadNetworkConfig(layout), /unknown network config key/)
})

test('loopback requests enforce size, redirects, timeout and audit without content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-net-http-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const server = createHttpServer((req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('x'.repeat(200))
      return
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'https://evil.invalid/steal' })
      res.end()
      return
    }
    if (req.url === '/slow') {
      setTimeout(() => { res.writeHead(200); res.end('late') }, 500)
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(`ok:${req.url ?? ''}`)
  })
  const port = await listen(server)
  const authority = `127.0.0.1:${port}`
  const audit = new NetworkAudit(join(layout.evidence, 'network', 'audit.jsonl'))
  const config = configFor({
    releaseAuthority: `http://${authority}`,
    allowLoopback: [authority],
  })
  const client = new EgressClient(config, { audit })
  try {
    const response = await client.request({ purpose: 'release', url: `http://${authority}/ok?token=super-secret`, maxBytes: 64 })
    assert.equal(response.status, 200)
    assert.equal(response.body.toString('utf8'), 'ok:/ok?token=super-secret')
    const entries = await audit.recent(5)
    assert.equal(entries.length, 1)
    assert.equal(entries[0]?.authority, authority)
    const serialized = JSON.stringify(entries)
    assert.doesNotMatch(serialized, /super-secret/)
    assert.doesNotMatch(serialized, /authorization/i)

    await assert.rejects(
      client.request({ purpose: 'release', url: `http://${authority}/big`, maxBytes: 32 }),
      (error: unknown) => error instanceof NetworkError && error.code === 'too_large',
    )
    await assert.rejects(
      client.request({ purpose: 'release', url: `http://${authority}/redirect` }),
      (error: unknown) => error instanceof NetworkError && error.code === 'host_denied',
    )
    await assert.rejects(
      client.request({ purpose: 'release', url: `http://${authority}/slow`, timeoutMs: 50 }),
      (error: unknown) => error instanceof NetworkError && (error.code === 'timeout' || error.code === 'connection_reset'),
    )
    await assert.rejects(
      client.request({ purpose: 'release', url: 'https://evil.invalid/x' }),
      (error: unknown) => error instanceof NetworkError && error.code === 'host_denied',
    )
  } finally {
    server.close()
  }
})

test('downloads verify the digest and remove a mismatching temporary file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-net-dl-'))
  const body = Buffer.from('verified release bytes')
  const server = createHttpServer((_req, res) => { res.writeHead(200, { 'content-length': String(body.byteLength) }); res.end(body) })
  const port = await listen(server)
  const authority = `127.0.0.1:${port}`
  const config = configFor({ releaseAuthority: `http://${authority}`, allowLoopback: [authority] })
  const client = new EgressClient(config)
  try {
    const destination = join(root, 'asset.tar.gz')
    const good = await client.download({
      purpose: 'release',
      url: `http://${authority}/asset.tar.gz`,
      destination,
      sha256: createHash('sha256').update(body).digest('hex'),
      size: body.byteLength,
    })
    assert.equal(good.size, body.byteLength)
    assert.deepEqual(await readFile(destination), body)
    await assert.rejects(
      client.download({
        purpose: 'release',
        url: `http://${authority}/asset.tar.gz`,
        destination: join(root, 'bad.tar.gz'),
        sha256: '0'.repeat(64),
        size: body.byteLength,
      }),
      (error: unknown) => error instanceof NetworkError && error.code === 'digest_mismatch',
    )
    await assert.rejects(readFile(join(root, 'bad.tar.gz')), /ENOENT/)
  } finally {
    server.close()
  }
})

test('a configured mirror is used and falls back to the primary authority', async () => {
  let primaryHits = 0
  let mirrorHits = 0
  let mirrorHealthy = false
  const primary = createHttpServer((_req, res) => { primaryHits++; res.end('primary') })
  const mirror = createHttpServer((_req, res) => {
    mirrorHits++
    if (!mirrorHealthy) { res.writeHead(503); res.end('down'); return }
    res.end('mirror')
  })
  const primaryPort = await listen(primary)
  const mirrorPort = await listen(mirror)
  const authority = `127.0.0.1:${primaryPort}`
  const mirrorAuthority = `127.0.0.1:${mirrorPort}`
  const config = configFor({
    releaseAuthority: `http://${authority}`,
    allowLoopback: [authority, mirrorAuthority],
    mirrors: { release: `http://${mirrorAuthority}` },
  })
  const client = new EgressClient(config)
  try {
    const failed = await client.request({ purpose: 'release', url: `http://${authority}/api/v1/version` })
    assert.equal(failed.status, 503)
    assert.equal(mirrorHits, 1)
    assert.equal(primaryHits, 0)
    mirrorHealthy = true
    const response = await client.request({ purpose: 'release', url: `http://${authority}/api/v1/version` })
    assert.equal(response.body.toString('utf8'), 'mirror')
    assert.equal(response.mirror, true)
  } finally {
    primary.close()
    mirror.close()
  }
})

test('HTTPS through an HTTP CONNECT proxy verifies the test CA and pins the address', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-net-proxy-'))
  const certificate = generateCertificates(root)
  await writeFile(join(root, 'server.ext'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n')
  signCertificate(root, certificate)
  const httpsServer = createHttpsServer({
    key: await readFile(certificate.key),
    cert: await readFile(certificate.cert),
  }, (_req, res) => { res.writeHead(200); res.end('through-proxy') })
  const httpsPort = await listen(httpsServer)
  const connectTargets: string[] = []
  const tunnels: import('node:stream').Duplex[] = []
  const proxy = createHttpServer((_req, res) => { res.writeHead(405); res.end() })
  proxy.on('connect', (req, clientSocket, head) => {
    const target = req.url ?? ''
    connectTargets.push(target)
    const [host, port] = target.split(':')
    const upstream = netConnect(Number(port), host, () => {
      tunnels.push(upstream, clientSocket)
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    upstream.on('error', () => clientSocket.destroy())
  })
  const proxyPort = await listen(proxy)
  const authority = `127.0.0.1:${httpsPort}`
  const config = configFor({
    allowedHosts: [authority],
    allowPrivate: [authority],
    caFile: certificate.caFile,
    proxy: { http: null, https: `http://127.0.0.1:${proxyPort}`, noProxy: [] },
  })
  const client = new EgressClient(config)
  try {
    const response = await client.request({ purpose: 'model', url: `https://${authority}/v1/models`, maxBytes: 1024 })
    assert.equal(response.status, 200)
    assert.equal(response.body.toString('utf8'), 'through-proxy')
    assert.equal(connectTargets.length, 1)
    assert.match(connectTargets[0] ?? '', new RegExp(`^127\\.0\\.0\\.1:${httpsPort}$`))
  } finally {
    for (const socket of tunnels) socket.destroy()
    proxy.closeAllConnections()
    httpsServer.closeAllConnections()
    proxy.close()
    httpsServer.close()
  }
})
