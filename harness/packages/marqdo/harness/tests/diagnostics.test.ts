/**
 * Diagnostics behavior: default redaction, local report store, deduplication,
 * explicit confirmation, Gitea issue/comment submission, attachment upload,
 * offline queueing, rate limiting and removal. The issue endpoint is a local
 * HTTP server explicitly admitted through the network policy.
 */

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ensureMdhHome } from '../src/core/home.ts'
import { EgressClient } from '../src/network/client.ts'
import { attachFile, DiagnosticError, DiagnosticsStore } from '../src/diagnostics/store.ts'
import type { DiagnosticIdentity } from '../src/diagnostics/store.ts'

/** A fixed identity so fingerprints stay stable. */
const identity: DiagnosticIdentity = {
  app: { name: 'marqdo-harness', version: '0.1.0', source_sha: 'a'.repeat(40) },
  platform: { target: 'x86_64-unknown-linux-gnu', os: 'linux', node: 'v24.22.3' },
  runtime: {
    installed: true, version: '3.0.0-rc.6', source_sha: 'b'.repeat(40),
    bundle_digest: 'sha256:' + 'c'.repeat(64), protocols: { analysis: 'marqdo.analysis', observation: 'marqdo.observation' },
  },
  tools: [{ command: 'knowledge', version: '0.1.0-beta.3' }],
  environment_id: 'cli-3.0.0-rc.6-8dc0b006302e',
}

/** Recorded request body and headers. */
interface Recorded {
  url: string
  method: string
  authorization: string | undefined
  body: Buffer
}

/** Start the fake Gitea API. */
async function startGitea(): Promise<{ server: Server; port: number; recorded: Recorded[]; stop: () => void }> {
  const recorded: Recorded[] = []
  let issueNumber = 0
  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = Buffer.concat(chunks)
    recorded.push({ url: req.url ?? '', method: req.method ?? 'GET', authorization: req.headers.authorization, body })
    res.setHeader('content-type', 'application/json')
    if (req.url?.endsWith('/issues') === true) {
      issueNumber += 1
      res.statusCode = 201
      res.end(JSON.stringify({ number: issueNumber, html_url: `http://127.0.0.1/issues/${issueNumber}` }))
      return
    }
    if (req.url?.includes('/comments') === true) {
      res.statusCode = 201
      res.end(JSON.stringify({ number: 1, html_url: 'http://127.0.0.1/issues/1#comment' }))
      return
    }
    if (req.url?.includes('/assets') === true) {
      res.statusCode = 201
      res.end(JSON.stringify({ name: 'attachment' }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ message: 'not found' }))
  }
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return {
    server,
    port: address.port,
    recorded,
    stop: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

/** Build a store over a private temporary home. */
async function makeStore(options: { limitPerHour?: number } = {}): Promise<{
  store: DiagnosticsStore
  layout: Awaited<ReturnType<typeof ensureMdhHome>>
  gitea: Awaited<ReturnType<typeof startGitea>>
}> {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-diag-'))
  const layout = await ensureMdhHome(join(root, 'home'))
  const gitea = await startGitea()
  const authority = `127.0.0.1:${gitea.port}`
  const network = await EgressClient.open(layout, {
    issueEndpoint: `http://${authority}/api/v1`,
    allowLoopback: [authority],
    audit: false,
  })
  const store = new DiagnosticsStore({
    layout,
    network,
    identity: async () => identity,
    workspace: () => join(root, 'workspace'),
    ...(options.limitPerHour === undefined ? {} : { limitPerHour: options.limitPerHour }),
  })
  return { store, layout, gitea }
}

test('capture redacts paths, secrets and sensitive fields before writing', async () => {
  const { store, layout, gitea } = await makeStore()
  const token = 'gitea-token-value-123456'
  process.env.MQDH_DIAGNOSTICS_TEST_TOKEN = token
  try {
    const ref = await store.capture({
      code: 'bootstrap.digest_mismatch',
      area: 'bootstrap',
      phase: 'download',
      message: `failed under ${layout.home} with token ${token}`,
      detail: { path: join(layout.home, 'secret.txt'), token, nested: { authorization: `Bearer ${token}` } },
      cause: new Error(`cause at ${layout.home}`),
    })
    assert.equal(ref.persisted, true)
    const report = await store.read(ref.report_id)
    assert.ok(report)
    const text = JSON.stringify(report)
    assert.doesNotMatch(text, new RegExp(token))
    assert.doesNotMatch(text, new RegExp(layout.home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(report.error.message, /\$MQDH_HOME/)
    assert.equal(report.redaction.applied, true)
    assert.equal(report.target.repository, 'cflmy/marqdo-app-harness')
    assert.match(report.fingerprint, /^[0-9a-f]{32}$/)
    const summary = await readFile(join(store.root, ref.report_id, 'summary.md'), 'utf8')
    assert.match(summary, /已移除/)
    assert.doesNotMatch(summary, new RegExp(token))
  } finally {
    delete process.env.MQDH_DIAGNOSTICS_TEST_TOKEN
    gitea.stop()
  }
})

test('repeated failures share one report and count occurrences', async () => {
  const { store, gitea } = await makeStore()
  try {
    const first = await store.capture({ code: 'network.timeout', area: 'network', phase: 'request', message: 'timed out after 1000 ms' })
    const second = await store.capture({ code: 'network.timeout', area: 'network', phase: 'request', message: 'timed out after 900 ms' })
    const third = await store.capture({ code: 'network.proxy_failed', area: 'network', phase: 'request', message: 'proxy refused' })
    assert.equal(second.report_id, first.report_id)
    assert.equal(second.duplicate_of, first.report_id)
    assert.equal(second.occurrences, 2)
    assert.notEqual(third.report_id, first.report_id)
    const report = await store.read(first.report_id)
    assert.equal(report?.occurrences, 2)
    assert.equal((await store.list()).length, 2)
  } finally {
    gitea.stop()
  }
})

test('submission requires confirmation, stores the token privately and deduplicates', async () => {
  const { store, layout, gitea } = await makeStore()
  try {
    const ref = await store.capture({ code: 'cli.protocol_violation', area: 'cli', phase: 'run', message: 'Analysis digest mismatch' })
    await assert.rejects(store.submit(ref.report_id, { confirm: false }), (error: unknown) => error instanceof DiagnosticError && error.code === 'confirmation_required')
    assert.equal(gitea.recorded.length, 0)

    const preview = await store.preview(ref.report_id)
    assert.match(preview.title, /\[cli\] cli\.protocol_violation/)
    assert.match(preview.body, /Analysis digest mismatch/)

    await store.saveToken('token-value-123456')
    const credential = JSON.parse(await readFile(join(layout.config, 'credentials.json'), 'utf8'))
    assert.equal(credential.gitea.token, 'token-value-123456')
    const result = await store.submit(ref.report_id, { confirm: true })
    assert.equal(result.status, 'submitted')
    assert.equal(result.issue_url, 'http://127.0.0.1/issues/1')
    assert.equal(gitea.recorded.length, 1)
    const sent = gitea.recorded[0]
    assert.equal(sent?.method, 'POST')
    assert.match(sent?.url ?? '', /\/repos\/cflmy\/marqdo-cli\/issues$/)
    assert.equal(sent?.authorization, 'token token-value-123456')
    const body = sent?.body.toString('utf8') ?? ''
    assert.match(body, /cli\.protocol_violation/)
    assert.doesNotMatch(body, /token-value-123456/)
    assert.doesNotMatch(body, /PRIVATE_KEY|password/)

    // The same fingerprint inside 24 h appends a comment instead of a new issue.
    const duplicate = await store.capture({ code: 'cli.protocol_violation', area: 'cli', phase: 'run', message: 'Analysis digest mismatch' })
    const commented = await store.submit(duplicate.report_id, { confirm: true })
    assert.equal(commented.status, 'deduplicated')
    assert.equal(commented.comment, true)
    assert.match(gitea.recorded[1]?.url ?? '', /\/issues\/1\/comments$/)
  } finally {
    gitea.stop()
  }
})

test('attachments are uploaded only when selected and stay inside the report', async () => {
  const { store, layout, gitea } = await makeStore()
  try {
    const ref = await store.capture({ code: 'knowledge.compile_failed', area: 'knowledge', phase: 'compile', message: 'compile failed' })
    const report = await store.read(ref.report_id)
    assert.ok(report)
    await attachFile(layout, report, 'evidence.log', Buffer.from('bounded evidence'))
    await store.saveToken('token-value-123456')
    const result = await store.submit(ref.report_id, { confirm: true, attachments: ['evidence.log', '../escape'] })
    assert.deepEqual(result.attachments_uploaded, ['evidence.log'])
    assert.equal(result.attachment_errors.length, 1)
    const upload = gitea.recorded.find(entry => entry.url.includes('/assets'))
    assert.ok(upload)
    assert.match(upload.body.toString('utf8'), /bounded evidence/)
    assert.match(upload.url, /name=evidence\.log/)
  } finally {
    gitea.stop()
  }
})

test('offline submission queues, rate limiting is enforced, delete removes local data', async () => {
  const { store, gitea } = await makeStore({ limitPerHour: 1 })
  try {
    const first = await store.capture({ code: 'web.request_failed', area: 'web', phase: 'http', message: 'handler failed' })
    const queued = await store.submit(first.report_id, { confirm: true, offline: true })
    assert.equal(queued.status, 'queued')
    assert.equal(gitea.recorded.length, 0)
    assert.equal((await store.list())[0]?.status, 'queued')

    await store.saveToken('token-value-123456')
    await store.submit(first.report_id, { confirm: true })
    const second = await store.capture({ code: 'bootstrap.disk_insufficient', area: 'bootstrap', phase: 'platform', message: 'disk full' })
    await assert.rejects(
      store.submit(second.report_id, { confirm: true }),
      (error: unknown) => error instanceof DiagnosticError && error.code === 'rate_limited',
    )

    await store.delete(second.report_id)
    await assert.rejects(readFile(join(store.root, second.report_id, 'report.json')), /ENOENT/)
    const exported = await store.export(first.report_id, join(store.root, 'export-test'))
    assert.ok(exported.files.includes('report.json'))
    assert.ok((await readdir(join(store.root, 'export-test'))).length >= 2)
  } finally {
    gitea.stop()
  }
})

test('a missing token is reported without any network request', async () => {
  const { store, gitea } = await makeStore()
  const previous = process.env.MQDH_GITEA_TOKEN
  delete process.env.MQDH_GITEA_TOKEN
  try {
    const ref = await store.capture({ code: 'view.export_failed', area: 'view', phase: 'export', message: 'export failed' })
    await assert.rejects(store.submit(ref.report_id, { confirm: true }), (error: unknown) => error instanceof DiagnosticError && error.code === 'token_missing')
    assert.equal(gitea.recorded.length, 0)
  } finally {
    if (previous !== undefined) process.env.MQDH_GITEA_TOKEN = previous
    gitea.stop()
  }
})
