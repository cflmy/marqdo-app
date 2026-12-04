/** Product CLI parsing, JSON output and safe command behavior. */

import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { parseCommandLine, runProductCli } from '../src/cli/main.ts'
import { MdhRuntime } from '../src/runtime.ts'
import { APP_VERSION } from '../src/version.ts'

/** Collect CLI output. */
function sink(): { out: string[]; err: string[]; io: { stdout: (text: string) => void; stderr: (text: string) => void } } {
  const out: string[] = []
  const err: string[] = []
  return { out, err, io: { stdout: text => out.push(text), stderr: text => err.push(text) } }
}

test('command line parsing supports flags, values and repeated options', () => {
  const parsed = parseCommandLine(['report', 'submit', 'abc', '--confirm', '--repo', 'cflmy/marqdo-cli', '--attach=x', '--attach', 'y'])
  assert.equal(parsed.command, 'report')
  assert.equal(parsed.subcommand, 'submit')
  assert.deepEqual(parsed.positionals, ['abc'])
  assert.equal(parsed.flags.get('confirm')?.[0], 'true')
  assert.equal(parsed.flags.get('repo')?.[0], 'cflmy/marqdo-cli')
  assert.deepEqual(parsed.flags.get('attach'), ['x', 'y'])
})

test('version and help do not require a runtime', async () => {
  const version = sink()
  assert.equal(await runProductCli(['--version'], { io: version.io }), 0)
  assert.equal(version.out.join(''), `mqdh ${APP_VERSION}\n`)
  const help = sink()
  assert.equal(await runProductCli(['help'], { io: help.io }), 0)
  assert.match(help.out.join(''), /bootstrap/)
  assert.match(help.out.join(''), /report list\|show\|export\|submit/)
})

test('unknown commands and missing confirmation exit with a usage error', async () => {
  const unknown = sink()
  assert.equal(await runProductCli(['nope'], { io: unknown.io }), 2)
  assert.match(unknown.err.join(''), /unknown product command/)
  const root = await mkdtemp(join(tmpdir(), 'mqdh-cli-'))
  const runtime = await MdhRuntime.create({ home: join(root, 'home'), workspace: join(root, 'ws') })
  const missing = sink()
  assert.equal(await runProductCli(['report', 'submit', 'x'], { io: missing.io, runtime: async () => runtime }), 2)
  assert.match(missing.err.join(''), /requires --confirm/)
})

test('doctor and report list emit stable JSON over one runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-cli-'))
  const runtime = await MdhRuntime.create({ home: join(root, 'home'), workspace: join(root, 'ws') })
  const doctor = sink()
  const code = await runProductCli(['doctor', '--json'], { io: doctor.io, runtime: async () => runtime })
  assert.equal(code, 1)
  const parsed = JSON.parse(doctor.out.join('')) as { schema: string; checks: unknown[] }
  assert.equal(parsed.schema, 'marqdo.mqdh.doctor')
  assert.ok(parsed.checks.length > 0)

  const reports = sink()
  assert.equal(await runProductCli(['report', 'list', '--json'], { io: reports.io, runtime: async () => runtime }), 0)
  assert.deepEqual(JSON.parse(reports.out.join('')), [])

  const audit = sink()
  assert.equal(await runProductCli(['network', 'audit', '--json'], { io: audit.io, runtime: async () => runtime }), 0)
  assert.deepEqual(JSON.parse(audit.out.join('')), [])
})

test('a token is read from stdin and stored without appearing in output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-cli-'))
  const runtime = await MdhRuntime.create({ home: join(root, 'home'), workspace: join(root, 'ws') })
  const output = sink()
  const token = 'token-value-123456'
  const code = await runProductCli(['report', 'token', '--stdin'], {
    runtime: async () => runtime,
    io: { ...output.io, stdin: async () => token },
  })
  assert.equal(code, 0)
  assert.doesNotMatch(output.out.join(''), new RegExp(token))
  assert.equal(await runtime.diagnostics.hasToken(), true)
})

test('status emits a read-only app and ecosystem version view', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-cli-'))
  const runtime = await MdhRuntime.create({ home: join(root, 'home'), workspace: join(root, 'ws') })
  const view = sink()
  const code = await runProductCli(['status', '--json'], { io: view.io, runtime: async () => runtime })
  assert.equal(code, 0)
  const parsed = JSON.parse(view.out.join('')) as {
    schema: string
    app: { version: string; home: string }
    ecosystem: { runtime: { installed: boolean }; std: { installed: boolean; modules: string[] } }
    privacy: { telemetry: boolean; sessionUpload: boolean; pluginInstall: boolean }
    update: { schema: string; channel: string; checked_at: string | null; latest: unknown }
  }
  assert.equal(parsed.schema, 'marqdo.mqdh.status')
  assert.equal(parsed.app.version, APP_VERSION)
  assert.equal(parsed.ecosystem.runtime.installed, false)
  assert.equal(parsed.ecosystem.std.installed, false)
  assert.deepEqual(parsed.privacy, { telemetry: false, sessionUpload: false, pluginInstall: false })
  assert.equal(parsed.update.schema, 'marqdo.mqdh.update')
  assert.equal(parsed.update.channel, 'stable')
  assert.equal(parsed.update.checked_at, null)
  assert.equal(parsed.update.latest, null)
  const text = sink()
  assert.equal(await runProductCli(['status'], { io: text.io, runtime: async () => runtime }), 0)
  assert.match(text.out.join(''), /^app: /)
  assert.match(text.out.join(''), /privacy: telemetry=false/)
  assert.match(text.out.join(''), /update: channel=stable checked=never/)
})
