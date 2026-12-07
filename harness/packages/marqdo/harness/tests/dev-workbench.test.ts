/**
 * Unit and real-CLI integration tests for Marqdo ecosystem component development (#54).
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MdhRuntime } from '../src/runtime.ts'
import { runProductCli } from '../src/cli/main.ts'
import { createTools } from '../src/tools/index.ts'
import type { ComponentKind } from '../src/dev/types.ts'

const REAL_MARQDO_BIN = process.env.MARQDO_BIN
  || (existsSync('$HOME/marqdo/.build/cli-target/release/marqdo')
    ? '$HOME/marqdo/.build/cli-target/release/marqdo'
    : undefined)

async function withEnvRuntime<T>(
  cliBin: string | undefined,
  fn: (runtime: MdhRuntime, workspace: string) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-dev-test-'))
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  const prev = process.env.MQDH_CLI_BIN
  if (cliBin) process.env.MQDH_CLI_BIN = cliBin
  else delete process.env.MQDH_CLI_BIN
  try {
    const runtime = await MdhRuntime.create({ home, workspace })
    return await fn(runtime, workspace)
  } finally {
    if (prev === undefined) delete process.env.MQDH_CLI_BIN
    else process.env.MQDH_CLI_BIN = prev
    await rm(root, { recursive: true, force: true })
  }
}

test('scaffold and verify all four component kinds (tool, std, ext, app) with real CLI', async (t) => {
  await withEnvRuntime(REAL_MARQDO_BIN, async (runtime) => {
    const kinds: ComponentKind[] = ['tool', 'std', 'ext', 'app']
    for (const kind of kinds) {
      const name = `sample-${kind}-comp`
      const scaffold = await runtime.dev.scaffold({ kind, name })
      assert.equal(scaffold.kind, kind)
      assert.equal(scaffold.relative_root, name)
      assert.ok(scaffold.files.includes('README.md'))
      assert.ok(scaffold.files.includes('AGENTS.md'))
      assert.ok(scaffold.files.includes('examples/positive.mq.md'))
      assert.ok(scaffold.files.includes('examples/negative.mq.md'))
      assert.ok(scaffold.files.includes('scripts/ci.sh'))

      const inspection = await runtime.dev.inspect(name)
      assert.equal(inspection.detectedKind, kind)
      assert.equal(inspection.hasConventionMarker, true)
      assert.ok(inspection.positiveExamples.length >= 1)
      assert.ok(inspection.negativeExamples.length >= 1)

      const evidence = await runtime.dev.verify({ relativeDir: name })
      assert.equal(evidence.component_kind, kind)
      if (REAL_MARQDO_BIN) {
        assert.equal(evidence.status, 'PASS', `expected PASS for ${kind}, got findings: ${JSON.stringify(evidence.compliance.findings)}`)
        assert.equal(evidence.cli.available, true)
        assert.match(evidence.cli.bin_digest ?? '', /^sha256:[0-9a-f]{64}$/)
        assert.ok(evidence.commands.length >= 2)
        assert.ok(evidence.markdown.includes('`PASS`'))
      } else {
        t.diagnostic('MARQDO_BIN not available; verifying honest UNVERIFIED reporting')
        assert.equal(evidence.status, 'UNVERIFIED')
        assert.equal(evidence.cli.available, false)
        assert.ok(evidence.unverified.length > 0)
      }
    }
  })
})

test('compliance audit fails closed on missing marker, missing negative example, secrets, private paths, bad ext/tool contracts', async () => {
  await withEnvRuntime(undefined, async (runtime, workspace) => {
    // 1. Tool with invalid protocol version + missing AGENTS marker + secret + private path
    await runtime.dev.scaffold({ kind: 'tool', name: 'bad-tool' })
    const badToolDir = join(workspace, 'bad-tool')
    await writeFile(join(badToolDir, 'AGENTS.md'), '# AGENTS.md\nno marker here\n', 'utf8')
    await writeFile(join(badToolDir, 'tool.json'), JSON.stringify({
      name: 'bad-tool',
      version: '0.1.0',
      requires: { api_revision: 99, analysis: 99, observation: 2 },
    }, null, 2))
    await writeFile(join(badToolDir, 'src', 'leak.mjs'), 'const k = "sk-1234567890abcdef123456"; const p = "/root/private/key.pem";\n', 'utf8')
    await rm(join(badToolDir, 'examples', 'negative.mq.md'))

    const toolReport = await runtime.dev.check({ relativeDir: 'bad-tool', runCliChecks: false })
    assert.equal(toolReport.status, 'FAIL')
    const toolCodes = new Set(toolReport.findings.map(f => f.code))
    assert.ok(toolCodes.has('dev.minset.missing_convention_marker'))
    assert.ok(toolCodes.has('dev.minset.missing_negative_example'))
    assert.ok(toolCodes.has('dev.tool.unsupported_api_revision'))
    assert.ok(toolCodes.has('dev.tool.unsupported_analysis_version'))
    assert.ok(toolCodes.has('dev.tool.unsupported_observation_version'))
    assert.ok(toolCodes.has('dev.leak.openai_key'))
    assert.ok(toolCodes.has('dev.leak.private_path'))

    // 2. Ext injecting raw HTML/JS and private CLI crate + nested .gitmodules
    await runtime.dev.scaffold({ kind: 'ext', name: 'bad-ext' })
    const badExtDir = join(workspace, 'bad-ext')
    await writeFile(join(badExtDir, 'src', 'bad.mjs'), 'import "marqdo-parser"; el.innerHTML = "<script>alert(1)</script>";\n', 'utf8')
    await writeFile(join(badExtDir, '.gitmodules'), '[submodule "nested"]\n\tpath = nested\n', 'utf8')
    const extReport = await runtime.dev.check({ relativeDir: 'bad-ext', runCliChecks: false })
    assert.equal(extReport.status, 'FAIL')
    const extCodes = new Set(extReport.findings.map(f => f.code))
    assert.ok(extCodes.has('dev.ext.private_cli_crate'))
    assert.ok(extCodes.has('dev.ext.raw_html_or_js'))
    assert.ok(extCodes.has('dev.antibloat.nested_gitmodules'))

    // 3. Scaffold rejects path traversal and non-empty directory overwrite
    await assert.rejects(() => runtime.dev.scaffold({ kind: 'app', name: 'escape-app', directory: '../outside' }), /escapes the workspace/)
    await assert.rejects(() => runtime.dev.scaffold({ kind: 'tool', name: 'bad-tool' }), /not empty/)
  })
})

test('CLI mqdh dev subcommands and Agent tools enforce approval boundaries', async () => {
  await withEnvRuntime(REAL_MARQDO_BIN, async (runtime) => {
    // CLI scaffold + inspect + check
    let out = ''
    const io = {
      stdout: (text: string) => { out += text },
      stderr: () => undefined,
      stdin: async () => '',
    }
    const code1 = await runProductCli(['dev', 'scaffold', '--kind', 'std', '--name', 'cli-std', '--json'], { io, runtime: async () => runtime })
    assert.equal(code1, 0)
    const created = JSON.parse(out) as { kind: string; relative_root: string }
    assert.equal(created.kind, 'std')
    assert.equal(created.relative_root, 'cli-std')

    out = ''
    const code2 = await runProductCli(['dev', 'verify', '--path', 'cli-std', '--json'], { io, runtime: async () => runtime })
    assert.equal(code2, 0)
    const verified = JSON.parse(out) as { status: string }
    assert.equal(verified.status, REAL_MARQDO_BIN ? 'PASS' : 'UNVERIFIED')

    // Agent tools: marqdo_dev_scaffold and marqdo_dev_verify require host approval
    let approvalOutcome: 'allowed-once' | 'rejected' = 'rejected'
    const fakeCtx = {
      get(key: string) {
        if (key === 'approval') {
          return {
            request: async () => approvalOutcome,
          }
        }
        return undefined
      },
    }
    const tools = createTools(fakeCtx as never, runtime)
    const scaffoldTool = tools.find(t => t.name === 'marqdo_dev_scaffold')!
    const inspectTool = tools.find(t => t.name === 'marqdo_dev_inspect')!
    const verifyTool = tools.find(t => t.name === 'marqdo_dev_verify')!

    const exec = { agent: { id: 'agent-1' }, callId: 'call-1', signal: new AbortController().signal }
    const denied = await scaffoldTool.execute({ kind: 'app', name: 'agent-app' }, exec) as { status: string; created: boolean }
    assert.equal(denied.status, 'not_approved')
    assert.equal(denied.created, false)

    approvalOutcome = 'allowed-once'
    const allowed = await scaffoldTool.execute({ kind: 'app', name: 'agent-app' }, exec) as { status: string; created: boolean }
    assert.equal(allowed.status, 'created')
    assert.equal(allowed.created, true)

    const inspected = await inspectTool.execute({ path: 'agent-app' }, exec) as { component_kind: string; summary: { errors: number } }
    assert.equal(inspected.component_kind, 'app')
    assert.equal(inspected.summary.errors, 0)

    const verifiedToolRes = await verifyTool.execute({ path: 'agent-app' }, exec) as { verified: boolean; status: string }
    assert.equal(verifiedToolRes.verified, true)
    assert.equal(verifiedToolRes.status, REAL_MARQDO_BIN ? 'PASS' : 'UNVERIFIED')
  })
})
