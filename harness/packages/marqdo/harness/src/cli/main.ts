/**
 * The product CLI behind `mqdh`.
 *
 * The launcher forwards product subcommands here; everything else goes to the
 * forked DSH launcher. Each command creates the same `MdhRuntime` the Web
 * workbench uses, so bootstrap/doctor/repair/report/update/network share one
 * implementation and one state store. JSON output is stable for automation.
 *
 * @module @marqdo/mqdh-harness/cli/main
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MdhRuntime } from '../runtime.ts'
import type { BootstrapState } from '../bootstrap/manager.ts'
import type { ReleaseChannel } from '../release/manifest.ts'
import { NETWORK_PURPOSES } from '../network/policy.ts'
import type { NetworkPurpose } from '../network/policy.ts'
import type { ComponentKind } from '../dev/types.ts'
import { APP_COMMAND, APP_VERSION } from '../version.ts'

/** Output sinks; injectable for tests. */
export interface CliIO {
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
  readonly stdin: () => Promise<string>
}

/** Options for one CLI invocation. */
export interface CliOptions {
  readonly io?: Partial<CliIO> | undefined
  /** Runtime factory override used by tests. */
  readonly runtime?: (() => Promise<MdhRuntime>) | undefined
}

/** Parsed command line. */
interface ParsedCommand {
  readonly command: string
  readonly subcommand: string | null
  readonly positionals: string[]
  readonly flags: Map<string, string[]>
}

/** Usage error. */
class UsageError extends Error {}

/** Parse `--key value`, `--key=value`, `--flag` and positionals. */
export function parseCommandLine(argv: readonly string[]): ParsedCommand {
  const positionals: string[] = []
  const flags = new Map<string, string[]>()
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (token === undefined) continue
    if (!token.startsWith('--')) {
      positionals.push(token)
      continue
    }
    const equals = token.indexOf('=')
    if (equals !== -1) {
      const key = token.slice(2, equals)
      addFlag(flags, key, token.slice(equals + 1))
      continue
    }
    const key = token.slice(2)
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      addFlag(flags, key, next)
      index++
      continue
    }
    addFlag(flags, key, 'true')
  }
  const command = positionals.shift() ?? 'help'
  const subcommand = positionals.shift() ?? null
  return { command, subcommand, positionals, flags }
}

/** Append one flag value. */
function addFlag(flags: Map<string, string[]>, key: string, value: string): void {
  const list = flags.get(key) ?? []
  list.push(value)
  flags.set(key, list)
}

/** Last value of one flag. */
function flag(parsed: ParsedCommand, name: string): string | undefined {
  return parsed.flags.get(name)?.at(-1)
}

/** Whether a boolean flag is set. */
function booleanFlag(parsed: ParsedCommand, name: string): boolean {
  const value = flag(parsed, name)
  return value === 'true' || value === '1' || value === 'yes'
}

/** Required flag value. */
function requireFlag(parsed: ParsedCommand, name: string): string {
  const value = flag(parsed, name)
  if (value === undefined || value === '') throw new UsageError(`missing --${name}`)
  return value
}

/** Reject flags that are not understood by one command. */
function allowFlags(parsed: ParsedCommand, allowed: readonly string[]): void {
  for (const name of parsed.flags.keys()) {
    if (!allowed.includes(name)) throw new UsageError(`unknown flag for ${parsed.command}: --${name}`)
  }
}

/** Render JSON with a trailing newline. */
function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** Print one bootstrap state in a stable human format. */
function bootstrapText(state: BootstrapState): string {
  const lines: string[] = []
  lines.push(`status: ${state.status}  phase: ${state.phase}  channel: ${state.channel}${state.runtime_channel === 'beta-fallback' ? ' (beta fallback)' : ''}`)
  if (state.environment !== null) {
    lines.push(`environment: ${state.environment.id}  cli ${state.environment.version}  bundle ${state.environment.bundle_digest}`)
  }
  for (const step of state.steps) {
    lines.push(`  [${step.status}] ${step.title}${step.detail === null ? '' : ` — ${step.detail}`}`)
  }
  if (state.last_error !== null) {
    lines.push(`error: ${state.last_error.code}: ${state.last_error.message}`)
    if (state.last_error.report_id !== null) lines.push(`report: ${state.last_error.report_id}`)
  }
  return `${lines.join('\n')}\n`
}

/** Print one report list row. */
function reportRow(entry: {
  report_id: string
  status: string
  occurrences: number
  repository: string
  issue_url: string | null
}): string {
  return `${entry.report_id}  ${entry.status}  x${entry.occurrences}  ${entry.repository}${entry.issue_url === null ? '' : `  ${entry.issue_url}`}`
}

/** Product help text. */
const HELP = `mqdh ${APP_VERSION} — Marqdo Harness

Usage: mqdh <command> [options]

Commands:
  bootstrap [--channel stable|beta] [--offline <dir>] [--force] [--json]
  status [--json]
  doctor [--json]
  repair [--json]
  report list|show|export|submit|delete|token [...]
  update check|plan|install|rollback|reconcile|notify [...]
  network check|audit [...]
  dev inspect|check|scaffold|verify [...]
  uninstall --confirm
  help | --version

Without a product command, arguments are forwarded to the forked DSH launcher.
`

/** Run one product command and return the process exit code. */
export async function runProductCli(argv: readonly string[], options: CliOptions = {}): Promise<number> {
  const io: CliIO = {
    stdout: options.io?.stdout ?? (text => process.stdout.write(text)),
    stderr: options.io?.stderr ?? (text => process.stderr.write(text)),
    stdin: options.io?.stdin ?? (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
      return Buffer.concat(chunks).toString('utf8')
    }),
  }
  const first = argv[0]
  if (first === '--version' || first === '-V' || first === 'version') {
    io.stdout(`${APP_COMMAND} ${APP_VERSION}\n`)
    return 0
  }
  if (first === '--help' || first === '-h' || first === 'help') {
    io.stdout(HELP)
    return 0
  }
  const parsed = parseCommandLine(argv)
  if (parsed.command === 'version') {
    io.stdout(`${APP_COMMAND} ${APP_VERSION}\n`)
    return 0
  }
  const runtime = options.runtime ?? (async () => await MdhRuntime.create())
  try {
    switch (parsed.command) {
      case 'bootstrap':
        return await runBootstrap(parsed, io, runtime)
      case 'status':
        return await runStatus(parsed, io, runtime)
      case 'doctor':
        return await runDoctor(parsed, io, runtime)
      case 'repair':
        return await runRepair(parsed, io, runtime)
      case 'report':
        return await runReport(parsed, io, runtime)
      case 'update':
        return await runUpdate(parsed, io, runtime)
      case 'network':
        return await runNetwork(parsed, io, runtime)
      case 'dev':
        return await runDev(parsed, io, runtime)
      case 'uninstall':
        return await runUninstall(parsed, io, runtime)
      default:
        throw new UsageError(`unknown product command: ${parsed.command}`)
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`mqdh: ${error.message}\n`)
      io.stderr(HELP)
      return 2
    }
    const message = error instanceof Error ? error.message : String(error)
    io.stderr(`mqdh: ${message}\n`)
    return 1
  }
}

/** `mqdh bootstrap`. */
async function runBootstrap(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  allowFlags(parsed, ['channel', 'offline', 'force', 'json'])
  const channel = flag(parsed, 'channel')
  if (channel !== undefined && channel !== 'stable' && channel !== 'beta') throw new UsageError('--channel must be stable or beta')
  const offline = flag(parsed, 'offline')
  const asJson = booleanFlag(parsed, 'json')
  const app = await runtime()
  const desktopProgress = process.env.MQDH_BOOTSTRAP_PROGRESS === '1'
  let last = ''
  const state = await app.bootstrap.run({
    ...(channel === undefined ? {} : { channel: channel as ReleaseChannel }),
    ...(offline === undefined ? {} : { offline }),
    ...(booleanFlag(parsed, 'force') ? { force: true } : {}),
    ...(asJson && !desktopProgress ? {} : {
      progress: (next: BootstrapState) => {
        if (desktopProgress) {
          const download = next.steps.find(step => step.id === 'download')
          const transfer = download?.status === 'running' ? download.transfer ?? { received: 0, total: null } : null
          const line = JSON.stringify({ phase: next.phase, transfer, error: next.last_error?.message })
          if (line !== last) {
            last = line
            io.stderr(line + '\n')
          }
          return
        }
        const line = `${next.status} ${next.phase}`
        if (line !== last) {
          last = line
          io.stderr(`[${next.phase}] ${next.steps.find(step => step.id === next.phase)?.detail ?? ''}\n`)
        }
      },
    }),
  })
  io.stdout(asJson ? json(state) : bootstrapText(state))
  return state.status === 'failed' ? 1 : 0
}

/** `mqdh status`: one read-only ecosystem/app version view. */
async function runStatus(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  expectNoSubcommand(parsed)
  allowFlags(parsed, ['json'])
  const app = await runtime()
  const status = await app.status()
  if (booleanFlag(parsed, 'json')) {
    io.stdout(json({
      schema: 'marqdo.mqdh.status',
      schema_version: 1,
      app: { version: APP_VERSION, home: status.home, workspace: status.workspace },
      platform: status.platform,
      node: status.node,
      ecosystem: status.ecosystem,
      market: status.market,
      knowledge: status.knowledge,
      privacy: status.privacy,
      update: status.update,
    }))
    return 0
  }
  const environment = status.ecosystem.current
  const version = environment ? `${environment.version} (${environment.id})` : 'not installed'
  const tools = status.ecosystem.tools.length === 0
    ? 'none'
    : status.ecosystem.tools.map(tool => `${tool.command} ${tool.version ?? 'unknown'}`).join(', ')
  io.stdout([
    `app: ${APP_VERSION}  home: ${status.home}`,
    `workspace: ${status.workspace}`,
    `platform: ${status.platform}  node: ${status.node}`,
    `runtime: ${status.ecosystem.runtime.version ?? 'not installed'}`,
    `environment: ${version}`,
    `bundle: ${status.ecosystem.std.version ?? 'not installed'} modules=${status.ecosystem.std.modules.length} digest=${status.ecosystem.std.digest ?? 'n/a'}`,
    `tools: ${tools}`,
    `market: entries=${status.market.entries} installed=${status.market.installed} enabled=${status.market.enabled}`,
    `knowledge: collections=${status.knowledge.collections} sources=${status.knowledge.sources} enabled=${status.knowledge.enabled}`,
    `privacy: telemetry=${String(status.privacy.telemetry)} session_upload=${String(status.privacy.sessionUpload)} plugin_install=${String(status.privacy.pluginInstall)}`,
    `update: channel=${status.update.channel} checked=${status.update.checked_at ?? 'never'} available=${String(status.update.update_available)} latest=${status.update.latest?.version ?? 'unknown'}${status.update.last_error === null ? '' : ` error=${status.update.last_error.code}`}`,
  ].join('\n') + '\n')
  return 0
}

/** `mqdh doctor`. */
async function runDoctor(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  expectNoSubcommand(parsed)
  allowFlags(parsed, ['json'])
  const app = await runtime()
  const report = await app.bootstrap.doctor()
  const asJson = booleanFlag(parsed, 'json')
  if (asJson) {
    io.stdout(json(report))
  } else {
    const lines = [
      `overall: ${report.overall}`,
      `app: ${report.app.version}  install: ${report.app.install_root}`,
      `platform: ${report.platform.target}  glibc=${report.platform.glibc ?? 'n/a'}  node=${report.platform.node}`,
      `disk: ${report.disk.free_bytes ?? 'unknown'} free / ${report.disk.required_bytes} required`,
      `network: ${report.network.release_authority}  offline=${String(report.network.offline)}  issue=${report.network.issue_endpoint}`,
      `runtime: ${report.runtime.version ?? 'not installed'}  bundle=${report.runtime.bundle_digest ?? 'n/a'}`,
      `bootstrap: ${report.bootstrap.status} (${report.bootstrap.phase})`,
      ...report.checks.map(check => `  [${check.status}] ${check.id}: ${check.detail}`),
    ]
    if (report.last_error !== null) lines.push(`last error: ${report.last_error.code}: ${report.last_error.message}`)
    io.stdout(`${lines.join('\n')}\n`)
  }
  return report.overall === 'fail' ? 1 : 0
}

/** `mqdh repair`. */
async function runRepair(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  expectNoSubcommand(parsed)
  allowFlags(parsed, ['json'])
  const app = await runtime()
  const report = await app.bootstrap.repair()
  if (booleanFlag(parsed, 'json')) {
    io.stdout(json(report))
  } else {
    const lines = [
      `status: ${report.status}`,
      `environment: ${report.environment.id ?? 'none'} healthy=${String(report.environment.healthy)}`,
      `staging removed: ${report.staging_removed.length}`,
      ...report.knowledge.map(item => `  knowledge ${item.collection}: ${item.ok ? 'ok' : 'failed'} — ${item.detail}`),
      ...report.notes,
    ]
    io.stdout(`${lines.join('\n')}\n`)
  }
  return report.status === 'repaired' ? 0 : 1
}

/** `mqdh report ...`. */
async function runReport(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  const subcommand = parsed.subcommand ?? 'list'
  const app = await runtime()
  const store = app.diagnostics
  switch (subcommand) {
    case 'list': {
      allowFlags(parsed, ['json', 'limit'])
      const limit = Number.parseInt(flag(parsed, 'limit') ?? '50', 10)
      const entries = await store.list(Number.isFinite(limit) ? limit : 50)
      if (booleanFlag(parsed, 'json')) io.stdout(json(entries))
      else io.stdout(`${entries.map(reportRow).join('\n') || 'no reports'}\n`)
      return 0
    }
    case 'show': {
      allowFlags(parsed, ['json'])
      const id = parsed.positionals[0]
      if (id === undefined) throw new UsageError('report show requires a report id')
      const report = await store.read(id)
      if (report === null) throw new Error(`unknown report: ${id}`)
      if (booleanFlag(parsed, 'json')) io.stdout(json(report))
      else {
        io.stdout(await readFile(join(store.root, id, 'summary.md'), 'utf8'))
      }
      return 0
    }
    case 'export': {
      allowFlags(parsed, ['out'])
      const id = parsed.positionals[0]
      if (id === undefined) throw new UsageError('report export requires a report id')
      const out = requireFlag(parsed, 'out')
      const result = await store.export(id, out)
      io.stdout(`${result.path}\n${result.files.join('\n')}\n`)
      return 0
    }
    case 'delete': {
      allowFlags(parsed, ['confirm'])
      const id = parsed.positionals[0]
      if (id === undefined) throw new UsageError('report delete requires a report id')
      if (!booleanFlag(parsed, 'confirm')) throw new UsageError('report delete requires --confirm')
      await store.delete(id)
      io.stdout(`deleted ${id}\n`)
      return 0
    }
    case 'token': {
      allowFlags(parsed, ['stdin'])
      if (!booleanFlag(parsed, 'stdin')) throw new UsageError('report token requires --stdin (the token is never accepted on argv)')
      const token = (await io.stdin()).trim()
      await store.saveToken(token)
      io.stdout('token stored in the private credential file\n')
      return 0
    }
    case 'submit': {
      allowFlags(parsed, ['repo', 'confirm', 'offline', 'attach', 'title', 'body', 'json'])
      const id = parsed.positionals[0]
      if (id === undefined) throw new UsageError('report submit requires a report id')
      if (!booleanFlag(parsed, 'confirm')) throw new UsageError('report submit requires --confirm')
      const result = await store.submit(id, {
        confirm: true,
        ...(flag(parsed, 'repo') === undefined ? {} : { repository: flag(parsed, 'repo') }),
        ...(flag(parsed, 'title') === undefined ? {} : { title: flag(parsed, 'title') }),
        ...(flag(parsed, 'body') === undefined ? {} : { body: flag(parsed, 'body') }),
        ...(parsed.flags.get('attach') === undefined ? {} : { attachments: parsed.flags.get('attach') }),
        ...(booleanFlag(parsed, 'offline') ? { offline: true } : {}),
      })
      if (booleanFlag(parsed, 'json')) {
        io.stdout(json(result))
      } else {
        io.stdout(`${result.status} ${result.repository}${result.issue_url === null ? '' : ` ${result.issue_url}`}\n`)
        if (result.attachments_uploaded.length > 0) io.stdout(`attachments: ${result.attachments_uploaded.join(', ')}\n`)
        for (const error of result.attachment_errors) io.stderr(`attachment: ${error}\n`)
      }
      return 0
    }
    default:
      throw new UsageError(`unknown report subcommand: ${subcommand}`)
  }
}

/** `mqdh update ...`. */
async function runUpdate(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  const subcommand = parsed.subcommand ?? 'check'
  const app = await runtime()
  const updater = app.updater
  switch (subcommand) {
    case 'check': {
      allowFlags(parsed, ['json', 'channel', 'force'])
      const channel = flag(parsed, 'channel')
      if (channel !== undefined && channel !== 'stable' && channel !== 'beta') throw new UsageError('--channel must be stable or beta')
      const state = await updater.check({
        ...(channel === undefined ? {} : { channel: channel as ReleaseChannel }),
        ...(booleanFlag(parsed, 'force') ? { force: true } : {}),
      })
      if (booleanFlag(parsed, 'json')) {
        io.stdout(json(state))
      } else {
        io.stdout([
          `current: ${state.current?.version ?? 'unknown'}`,
          `channel: ${state.channel}`,
          `latest: ${state.latest?.version ?? 'none'}${state.latest === null ? '' : ` (${state.latest.signature})`}`,
          `update available: ${String(state.update_available)}`,
          ...(state.latest === null ? [] : [
            `published: ${state.latest.published_at}`,
            `download: ${state.latest.asset.url}`,
            `release: ${state.latest.release_url}`,
            ...(state.latest.known_limits.length === 0 ? [] : ['known limits:']),
            ...state.latest.known_limits.map(limit => `  - ${limit}`),
            ...(state.latest.notes === null ? [] : ['release notes:', ...state.latest.notes.split('\n').map(line => `  ${line}`)]),
          ]),
          ...(state.last_error === null ? [] : [`error: ${state.last_error.code}: ${state.last_error.message}`]),
        ].join('\n') + '\n')
      }
      const benign = state.last_error === null || state.last_error.code === 'update.unavailable'
      return benign ? 0 : 1
    }
    case 'plan': {
      allowFlags(parsed, ['json', 'version', 'channel'])
      const channel = flag(parsed, 'channel')
      if (channel !== undefined && channel !== 'stable' && channel !== 'beta') throw new UsageError('--channel must be stable or beta')
      const requested = flag(parsed, 'version')?.replace(/^mqdh-v/, '')
      const plan = await updater.plan({
        ...(requested === undefined ? {} : { version: requested }),
        ...(channel === undefined ? {} : { channel: channel as ReleaseChannel }),
      })
      if (booleanFlag(parsed, 'json')) {
        io.stdout(json(plan))
      } else {
        io.stdout([
          `plan: ${plan.plan_id}`,
          `baseline: ${plan.baseline.version ?? 'unknown'}${plan.baseline.node === null ? '' : ` · Node ${plan.baseline.node.version}`}`,
          `target: ${plan.target.version}${plan.target.node === null ? '' : ` · Node ${plan.target.node.version}`}`,
          `restart required: ${String(plan.restart_required)}`,
          `download: ${plan.disk_bytes} bytes`,
          ...plan.steps.map((step, index) => `  ${index + 1}. ${step}`),
        ].join('\n') + '\n')
      }
      return 0
    }
    case 'install': {
      allowFlags(parsed, ['json', 'version', 'channel', 'confirm', 'plan'])
      if (!booleanFlag(parsed, 'confirm')) throw new UsageError('update install requires --confirm')
      const channel = flag(parsed, 'channel')
      if (channel !== undefined && channel !== 'stable' && channel !== 'beta') throw new UsageError('--channel must be stable or beta')
      const requested = flag(parsed, 'version')?.replace(/^mqdh-v/, '')
      const plan = flag(parsed, 'plan')
      const state = await updater.install({
        confirm: true,
        ...(requested === undefined ? {} : { version: requested }),
        ...(channel === undefined ? {} : { channel: channel as ReleaseChannel }),
        ...(plan === undefined ? {} : { plan }),
      })
      io.stdout(booleanFlag(parsed, 'json')
        ? json(state)
        : `activated ${state.current?.version ?? 'unknown'}${state.plan === null ? '' : ` (plan ${state.plan.plan_id})`}\n`)
      return 0
    }
    case 'rollback': {
      allowFlags(parsed, ['json', 'confirm'])
      if (!booleanFlag(parsed, 'confirm')) throw new UsageError('update rollback requires --confirm')
      const pointer = await updater.rollback({ confirm: true })
      io.stdout(booleanFlag(parsed, 'json') ? json(pointer) : `active ${pointer.version} (${pointer.install_id})\n`)
      return 0
    }
    case 'reconcile': {
      allowFlags(parsed, ['json', 'check', 'channel', 'force'])
      const channel = flag(parsed, 'channel')
      if (channel !== undefined && channel !== 'stable' && channel !== 'beta') throw new UsageError('--channel must be stable or beta')
      const state = await updater.reconcile({
        ...(booleanFlag(parsed, 'check') ? { check: true } : {}),
        ...(channel === undefined ? {} : { channel: channel as ReleaseChannel }),
        ...(booleanFlag(parsed, 'force') ? { force: true } : {}),
      })
      if (booleanFlag(parsed, 'json')) {
        io.stdout(json(state))
      } else {
        const preserved = state.reconciliation?.preserved_versions.length ?? 0
        io.stdout(`reconciled current=${state.current?.version ?? 'unknown'} preserved=${preserved} notification=${state.notification?.status ?? 'none'}\n`)
      }
      return 0
    }
    case 'notify': {
      allowFlags(parsed, ['json', 'status', 'id'])
      const status = flag(parsed, 'status')
      if (status !== 'seen' && status !== 'dismissed') throw new UsageError('--status must be seen or dismissed')
      const id = flag(parsed, 'id')
      const state = await updater.acknowledgeNotification({
        status,
        ...(id === undefined ? {} : { id }),
      })
      io.stdout(booleanFlag(parsed, 'json') ? json(state) : `notification ${state.notification?.id ?? 'none'} ${state.notification?.status ?? 'none'}\n`)
      return 0
    }
    default:
      throw new UsageError(`unknown update subcommand: ${subcommand}`)
  }
}

/** `mqdh network ...`. */
async function runNetwork(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  const subcommand = parsed.subcommand ?? 'check'
  const app = await runtime()
  if (subcommand === 'check') {
    allowFlags(parsed, ['json'])
    const probes = []
    for (const purpose of NETWORK_PURPOSES) probes.push(await app.network.probe(purpose))
    if (booleanFlag(parsed, 'json')) {
      io.stdout(json({ offline: app.network.config.offline, probes }))
    } else {
      const lines = probes.map(probe => `${probe.purpose}: ${probe.code}${probe.status === null ? '' : ` HTTP ${probe.status}`} — ${probe.reason}`)
      io.stdout(`${lines.join('\n')}\n`)
    }
    return probes.some(probe => probe.configured && !probe.allowed) ? 1 : 0
  }
  if (subcommand === 'audit') {
    allowFlags(parsed, ['json', 'limit'])
    const limit = Number.parseInt(flag(parsed, 'limit') ?? '20', 10)
    const entries = await app.network.recentAudit(Number.isFinite(limit) ? limit : 20)
    if (booleanFlag(parsed, 'json')) io.stdout(json(entries))
    else io.stdout(`${entries.map(entry => `${entry.at} ${entry.purpose} ${entry.authority} ${entry.outcome} ${entry.status ?? '-'} ${entry.bytes}B${entry.mirror ? ' mirror' : ''}`).join('\n') || 'no egress recorded'}\n`)
    return 0
  }
  throw new UsageError(`unknown network subcommand: ${subcommand}`)
}

/** `mqdh dev inspect|check|scaffold|verify`. */
async function runDev(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  const subcommand = parsed.subcommand ?? 'inspect'
  const app = await runtime()
  const parseKind = (raw: string | undefined): ComponentKind | undefined => {
    if (raw === undefined) return undefined
    if (raw === 'tool' || raw === 'std' || raw === 'ext' || raw === 'app') return raw
    throw new UsageError('--kind must be tool, std, ext, or app')
  }
  switch (subcommand) {
    case 'inspect': {
      allowFlags(parsed, ['path', 'kind', 'json'])
      const inspection = await app.dev.inspect(flag(parsed, 'path'), parseKind(flag(parsed, 'kind')))
      if (booleanFlag(parsed, 'json')) io.stdout(json(inspection))
      else io.stdout(`kind=${inspection.detectedKind} root=${inspection.relativeRoot} readme=${String(inspection.hasReadme)} agents=${String(inspection.hasAgents)} marker=${String(inspection.hasConventionMarker)} positive=${String(inspection.positiveExamples.length)} negative=${String(inspection.negativeExamples.length)}\n`)
      return 0
    }
    case 'check': {
      allowFlags(parsed, ['path', 'kind', 'offline', 'json'])
      const report = await app.dev.check({
        relativeDir: flag(parsed, 'path'),
        kind: parseKind(flag(parsed, 'kind')),
        runCliChecks: !booleanFlag(parsed, 'offline'),
      })
      if (booleanFlag(parsed, 'json')) {
        io.stdout(json(report))
      } else {
        io.stdout(`status=${report.status} kind=${report.component_kind} errors=${String(report.summary.errors)} warnings=${String(report.summary.warnings)}\n`)
        for (const f of report.findings) {
          io.stdout(`  [${f.severity}] ${f.code}${f.path ? ` (${f.path})` : ''}: ${f.message}\n`)
        }
      }
      return report.status === 'FAIL' ? 1 : 0
    }
    case 'scaffold': {
      allowFlags(parsed, ['kind', 'name', 'dir', 'description', 'domain', 'json'])
      const kind = parseKind(requireFlag(parsed, 'kind'))
      if (!kind) throw new UsageError('--kind is required')
      const name = requireFlag(parsed, 'name')
      const result = await app.dev.scaffold({
        kind,
        name,
        directory: flag(parsed, 'dir'),
        description: flag(parsed, 'description'),
        domain: flag(parsed, 'domain'),
      })
      if (booleanFlag(parsed, 'json')) io.stdout(json(result))
      else io.stdout(`scaffolded ${result.kind} "${result.name}" at ${result.relative_root} (${String(result.files.length)} files)\n`)
      return 0
    }
    case 'verify': {
      allowFlags(parsed, ['path', 'kind', 'json'])
      const evidence = await app.dev.verify({
        relativeDir: flag(parsed, 'path'),
        kind: parseKind(flag(parsed, 'kind')),
      })
      io.stdout(booleanFlag(parsed, 'json') ? json(evidence) : evidence.markdown)
      return evidence.status === 'FAIL' ? 1 : 0
    }
    default:
      throw new UsageError(`unknown dev subcommand: ${subcommand}`)
  }
}

/** `mqdh uninstall`. */
async function runUninstall(parsed: ParsedCommand, io: CliIO, runtime: () => Promise<MdhRuntime>): Promise<number> {
  expectNoSubcommand(parsed)
  allowFlags(parsed, ['confirm', 'json'])
  if (!booleanFlag(parsed, 'confirm')) throw new UsageError('uninstall requires --confirm')
  const app = await runtime()
  const result = await app.updater.uninstall({ confirm: true })
  io.stdout(booleanFlag(parsed, 'json') ? json(result) : `removed ${result.removed}\nuser data preserved at ${result.data_preserved}\n`)
  return 0
}

/** Reject an unexpected subcommand. */
function expectNoSubcommand(parsed: ParsedCommand): void {
  if (parsed.subcommand !== null) throw new UsageError(`unexpected argument: ${parsed.subcommand}`)
}

/** Re-export purposes for the launcher help and tests. */
export { NETWORK_PURPOSES }
export type { NetworkPurpose }
