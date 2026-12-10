/**
 * First-run bootstrap: from a clean home to a verified, usable Marqdo runtime.
 *
 * The state machine persists every phase before and after the action it
 * describes, so an interrupted run leaves a diagnosable state instead of a
 * half-installed environment. Installation is delegated to the ecosystem
 * transaction (verify, extract, smoke, atomic activation); this module adds
 * platform/disk checks, candidate resolution, resumable staging cleanup,
 * default Tool installation and real post-install smoke. It never carries
 * Marqdo source and never installs an arbitrary Ext or third-party Tool.
 *
 * @module @marqdo/mqdh-harness/bootstrap/manager
 */

import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withLock } from '../core/lock.ts'
import { readJson, writeJsonAtomic } from '../core/fsx.ts'
import type { MdhLayout } from '../core/home.ts'
import type { DiagnosticsSink } from '../diagnostics/contract.ts'
import { resolveInstallRoot } from '../distribution/install-root.ts'
import { EcosystemError } from '../ecosystem/manager.ts'
import type { EnvironmentManifest, InstallSmokeContext } from '../ecosystem/manager.ts'
import { discoverRelease, ReleaseError } from '../ecosystem/sources.ts'
import type { ReleaseCandidate, ReleasedComponent } from '../ecosystem/sources.ts'
import type { MarketIndexService } from '../market/index.ts'
import type { CapabilityView } from '../market/capabilities.ts'
import { MarqdoCli } from '../execution/cli.ts'
import { KnowledgeError } from '../knowledge/manager.ts'
import { NetworkError } from '../network/client.ts'
import { detectPlatform, MINIMUM_BOOTSTRAP_DISK_BYTES } from '../platform/detect.ts'
import type { PlatformReport } from '../platform/detect.ts'
import type { MdhRuntime } from '../runtime.ts'
import { compareVersions } from '../release/manifest.ts'
import type { ReleaseChannel } from '../release/manifest.ts'
import { APP_VERSION } from '../version.ts'

/** Persisted bootstrap-state schema. */
export const BOOTSTRAP_SCHEMA = 'marqdo.mqdh.bootstrap'

/** Product-onboarded marker schema. */
export const PRODUCT_SCHEMA = 'marqdo.mqdh.product'

/** Bootstrap lifecycle states. */
export type BootstrapStatus = 'never' | 'running' | 'ready' | 'degraded' | 'failed'

/** One step status. */
export type BootstrapStepStatus = 'pending' | 'running' | 'ok' | 'skipped' | 'failed'

/** One visible step. */
export interface BootstrapStep {
  readonly id: string
  readonly title: string
  readonly status: BootstrapStepStatus
  readonly detail: string | null
  readonly code: string | null
  readonly started_at: string | null
  readonly finished_at: string | null
  /** Actual bytes for the current archive, when reported by the downloader. */
  readonly transfer?: Readonly<{ received: number; total: number | null }>
}

/** One default Tool's state. */
export interface BootstrapToolState {
  readonly command: string
  readonly installed: boolean
  readonly version: string | null
  readonly tag: string | null
  readonly status: 'ok' | 'skipped' | 'failed'
  readonly code: string | null
  readonly detail: string | null
}

/** Real smoke evidence from one bootstrap run. */
export interface BootstrapSmoke {
  readonly analysis_digest: string | null
  readonly run_id: string | null
  readonly value: string | null
  readonly knowledge: { readonly mode: string; readonly hits: number } | null
}

/** Persisted and live bootstrap state. */
export interface BootstrapState {
  readonly schema: typeof BOOTSTRAP_SCHEMA
  readonly schema_version: 1
  readonly status: BootstrapStatus
  readonly phase: string
  readonly channel: ReleaseChannel
  /** Effective runtime channel; `beta-fallback` is disclosed when stable is empty. */
  readonly runtime_channel: 'stable' | 'beta' | 'beta-fallback' | null
  readonly platform: PlatformReport | null
  readonly environment: {
    readonly id: string
    readonly version: string
    readonly source_sha: string | null
    readonly bundle_digest: string
    readonly tag: string
  } | null
  readonly candidate: {
    readonly source: 'release' | 'offline'
    readonly tag: string
    readonly asset: string
    readonly sha256: string
    readonly source_sha: string | null
  } | null
  readonly tools: Readonly<Partial<Record<'knowledge' | 'view', BootstrapToolState>>>
  readonly smoke: BootstrapSmoke | null
  readonly steps: readonly BootstrapStep[]
  readonly last_error: { readonly code: string; readonly message: string; readonly report_id: string | null } | null
  readonly started_at: string | null
  readonly finished_at: string | null
  readonly updated_at: string
  readonly onboarded_at: string | null
  readonly evidence: string | null
}

/** Bootstrap-specific failure with a stable code. */
export class BootstrapError extends Error {
  override name = 'BootstrapError'
  readonly code: string

  constructor(code: string, message: string, options: { cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
  }
}

/** Options for one bootstrap run. */
export interface BootstrapRunOptions {
  /** Runtime channel; defaults to `MQDH_BOOTSTRAP_CHANNEL` or `stable`. */
  readonly channel?: ReleaseChannel | undefined
  /** Offline directory holding a trusted release archive. */
  readonly offline?: string | undefined
  /** Reinstall even when the active environment is healthy. */
  readonly force?: boolean | undefined
  /** Cancellation forwarded to downloads and smoke processes. */
  readonly signal?: AbortSignal | undefined
  /** Live state listener; every call carries real phase/byte information. */
  readonly progress?: ((state: BootstrapState) => void) | undefined
}

/** One doctor check. */
export interface DoctorCheck {
  readonly id: string
  readonly status: 'ok' | 'warn' | 'fail' | 'unverified'
  readonly detail: string
}

/** `mqdh doctor --json` result. */
export interface DoctorReport {
  readonly schema: 'marqdo.mqdh.doctor'
  readonly schema_version: 1
  readonly generated_at: string
  readonly app: { readonly version: string; readonly install_root: string }
  readonly platform: PlatformReport
  readonly disk: { readonly free_bytes: number | null; readonly required_bytes: number; readonly ok: boolean }
  readonly network: {
    readonly offline: boolean
    readonly release_authority: string
    readonly issue_endpoint: string
    readonly proxy_https: boolean
    readonly proxy_http: boolean
    readonly no_proxy_entries: number
    readonly mirrors: readonly string[]
    readonly recent_egress: readonly {
      readonly at: string
      readonly purpose: string
      readonly authority: string
      readonly status: number | null
      readonly outcome: string
      readonly mirror: boolean
    }[]
  }
  readonly runtime: {
    readonly installed: boolean
    readonly version: string | null
    readonly path: string | null
    readonly bundle_digest: string | null
    readonly protocols: Readonly<Record<string, unknown>>
    readonly tools: readonly { readonly command: string; readonly version: string | null }[]
  }
  readonly bootstrap: { readonly status: BootstrapStatus; readonly phase: string; readonly onboarded: boolean }
  readonly last_error: { readonly code: string; readonly message: string; readonly report_id: string | null } | null
  readonly checks: readonly DoctorCheck[]
  readonly overall: 'ok' | 'warn' | 'fail'
}

/** `mqdh repair --json` result. */
export interface RepairReport {
  readonly schema: 'marqdo.mqdh.repair'
  readonly schema_version: 1
  readonly generated_at: string
  readonly status: 'repaired' | 'needs_install' | 'failed'
  readonly staging_removed: readonly string[]
  readonly environment: { readonly id: string | null; readonly healthy: boolean; readonly problems: readonly string[] }
  readonly knowledge: readonly { readonly collection: string; readonly ok: boolean; readonly detail: string }[]
  readonly notes: readonly string[]
}

/** The smoke fixture is application-authored Markdown, not Marqdo source. */
const SMOKE_DOCUMENT = `# @knowledge 数学

## @exec 阶乘

\`if n <= 1\`

\`return 1\`

\`else\`

\`结果 = n * 阶乘(n=n-1)\`

\`return 结果\`

\`end\`
`

/** Static knowledge used only by the bootstrap compile/query smoke. */
const KNOWLEDGE_SMOKE = `# 引导验证

## 运行环境

本地知识集合在引导完成后可以编译和检索。
`

/** Archive kinds an offline directory may contain. */
type ArchiveKind = ReleasedComponent

/** Steps shown before the run starts. */
function initialSteps(): BootstrapStep[] {
  return [
    { id: 'platform', title: '检测平台与磁盘', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
    { id: 'home', title: '检查本地运行环境', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
    { id: 'candidate', title: '解析官方发行版本', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
    { id: 'download', title: '下载 Runtime 发行包', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
    { id: 'activate', title: '解压、装配 Std Bundle 并校验', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
    { id: 'smoke-runtime', title: '验证 CLI 与标准库可用性', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
    { id: 'tools', title: '安装默认工具（Knowledge / View）', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
    { id: 'smoke-knowledge', title: '验证本地知识索引', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
    { id: 'onboard', title: '完成环境配置', status: 'pending', detail: null, code: null, started_at: null, finished_at: null },
  ]
}

/** Resolve the default runtime release channel for this application build. */
export function defaultBootstrapChannel(appVersion = APP_VERSION): ReleaseChannel {
  const configured = process.env.MQDH_BOOTSTRAP_CHANNEL?.trim()
  if (configured === 'beta' || configured === 'stable') return configured
  return appVersion.includes('-') ? 'beta' : 'stable'
}

/** Empty state for a home that never bootstrapped. */
export function emptyBootstrapState(): BootstrapState {
  return {
    schema: BOOTSTRAP_SCHEMA,
    schema_version: 1,
    status: 'never',
    phase: 'idle',
    channel: defaultBootstrapChannel(),
    runtime_channel: null,
    platform: null,
    environment: null,
    candidate: null,
    tools: {},
    smoke: null,
    steps: initialSteps(),
    last_error: null,
    started_at: null,
    finished_at: null,
    updated_at: new Date(0).toISOString(),
    onboarded_at: null,
    evidence: null,
  }
}

/** Whether a path is an executable file. */
async function executable(path: string): Promise<boolean> {
  try {
    const info = await stat(path)
    if (!info.isFile()) return false
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Read the configured runtime channel. */
function envChannel(): ReleaseChannel {
  return defaultBootstrapChannel()
}

/** Read the configured offline directory. */
function envOffline(): string | undefined {
  const value = process.env.MQDH_BOOTSTRAP_OFFLINE?.trim()
  return value === undefined || value === '' ? undefined : value
}

/** Extract kind/version/target from a component archive name. */
export function parseArchiveIdentity(name: string): { kind: ArchiveKind; version: string; target: string } | null {
  const pattern = new RegExp(
    '^marqdo(?:-(knowledge|view|lint|prove))?-(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.]+)?)-'
    + '([a-z0-9_]+-(?:unknown|pc)-[a-z0-9-]+)\\.tar\\.gz$',
  )
  const match = pattern.exec(name)
  if (!match) return null
  const kind = (match[1] ?? 'cli') as ArchiveKind
  return { kind, version: match[2] ?? '', target: match[3] ?? '' }
}

/** Build the candidate record for a verified offline archive. */
function offlineCandidate(input: {
  archive: string
  assetName: string
  sha256: string
  size: number
  version: string
  kind: ArchiveKind
  target: string
}): ReleaseCandidate {
  return {
    component: input.kind,
    repo: input.kind === 'cli' ? 'marqdo-cli' : `marqdo-${input.kind}`,
    tag: `v${input.version}`,
    sourceSha: null,
    assetName: input.assetName,
    assetUrl: `file://${input.archive}`,
    assetSize: input.size,
    assetSha256: input.sha256,
    platform: input.target,
    prerelease: input.version.includes('-'),
    browserUrl: '',
    ci: null,
    dependencies: [],
  }
}

/** Whether a parsed state document has the minimal persisted identity. */
function isBootstrapState(value: Partial<BootstrapState> | undefined): value is BootstrapState {
  return value !== undefined
    && value.schema === BOOTSTRAP_SCHEMA
    && value.schema_version === 1
    && typeof value.status === 'string'
    && Array.isArray(value.steps)
}

/** The bootstrap orchestrator. */
export class BootstrapManager {
  readonly #runtime: MdhRuntime
  readonly #layout: MdhLayout
  readonly #reporter: DiagnosticsSink | null
  #live: BootstrapState | null = null

  constructor(runtime: MdhRuntime, options: { reporter?: DiagnosticsSink | null } = {}) {
    this.#runtime = runtime
    this.#layout = runtime.layout
    this.#reporter = options.reporter ?? null
  }

  /** Current live state when a run is in progress, otherwise the persisted state. */
  async state(): Promise<BootstrapState> {
    return this.#live ?? await this.#load()
  }

  /** The in-memory state of a run currently executing in this process. */
  live(): BootstrapState | null {
    return this.#live
  }

  /**
   * Start first-run bootstrap automatically in the background when the home has
   * no active runtime yet and auto-bootstrap is permitted by policy.
   *
   * Never touches the network when `network.offline` is true without an offline
   * package directory, never loops after a previous failure, and respects
   * `MQDH_AUTO_BOOTSTRAP=0`.
   * @returns true when a background bootstrap run was started.
   */
  async maybeAutoStart(): Promise<boolean> {
    if (process.env.MQDH_AUTO_BOOTSTRAP?.trim() === '0') return false
    if (this.#live?.status === 'running') return false
    const existing = await this.#load()
    const ecosystem = await this.#runtime.ecosystem.status()
    // A shipped tool release can be retired by a newer CLI after the runtime
    // itself is healthy. Retry failed default tools on a later start so users
    // do not have to discover `mqdh bootstrap --force`; the cooldown keeps a
    // still-failing release from probing the network on every launch.
    const failedTools = Object.values(existing.tools).some(tool => tool.status === 'failed')
    if (ecosystem.runtime.installed) {
      if (existing.status !== 'degraded' || !failedTools) return false
      const previous = Date.parse(existing.updated_at ?? existing.finished_at ?? '')
      if (Number.isFinite(previous) && Date.now() - previous < 5 * 60 * 1000) return false
    } else if (existing.status !== 'never') {
      return false
    }
    const offlineDir = envOffline()
    if (this.#runtime.network.config.offline && offlineDir === undefined) return false
    void this.run({
      channel: defaultBootstrapChannel(),
      ...(offlineDir === undefined ? {} : { offline: offlineDir }),
    }).catch(() => undefined)
    return true
  }

  /** Load the persisted state, falling back to an empty state. */
  async #load(): Promise<BootstrapState> {
    const raw = await readJson<Partial<BootstrapState>>(join(this.#layout.config, 'bootstrap.json'))
    return isBootstrapState(raw) ? raw : emptyBootstrapState()
  }

  /** Persist one state snapshot. */
  async #persist(state: BootstrapState): Promise<void> {
    await writeJsonAtomic(join(this.#layout.config, 'bootstrap.json'), state)
  }

  /** Write the terminal evidence file and return its path. */
  async #evidence(state: BootstrapState): Promise<string> {
    const directory = join(this.#layout.evidence, 'bootstrap')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const name = `${(state.started_at ?? new Date().toISOString()).replace(/[:.]/g, '-')}-${state.status}.json`
    const path = join(directory, name)
    await writeJsonAtomic(path, state)
    return path
  }

  /** Check whether the active environment is structurally usable. */
  async #health(): Promise<{ ok: boolean; environment: EnvironmentManifest | null; problems: string[] }> {
    const environment = await this.#runtime.ecosystem.current()
    if (!environment) return { ok: false, environment: null, problems: ['no active environment'] }
    const problems: string[] = []
    const root = join(this.#layout.environments, environment.id)
    if (!await executable(join(root, environment.cli_path))) problems.push('CLI binary is missing or not executable')
    if (await readJson<Record<string, unknown>>(join(root, 'RELEASE_INFO.json')) === undefined) {
      problems.push('RELEASE_INFO.json is missing')
    }
    const bundle = await stat(join(root, 'stdlib', 'stdlib.json')).catch(() => undefined)
    if (bundle === undefined) problems.push('adjacent Bundle manifest is missing')
    return { ok: problems.length === 0, environment, problems }
  }

  /**
   * Run bootstrap to a terminal state.
   *
   * Resolves with the terminal state; a `failed` state means no runtime was
   * activated and the previous environment is untouched.
   * @param options - channel, offline directory, force, cancellation and progress.
   */
  async run(options: BootstrapRunOptions = {}): Promise<BootstrapState> {
    const channel = options.channel ?? envChannel()
    const existing = await this.#load()
    if (options.force !== true && existing.status === 'ready' && (this.#live === null || this.#live.status !== 'running')) {
      const health = await this.#health()
      const ecosystem = await this.#runtime.ecosystem.status()
      const hasKnowledge = ecosystem.tools.some(tool => tool.command === 'knowledge')
      if (health.ok && hasKnowledge) {
        const onboarded = existing.onboarded_at ?? new Date().toISOString()
        const state: BootstrapState = { ...existing, onboarded_at: onboarded, updated_at: new Date().toISOString() }
        await this.#writeOnboarded(state, onboarded)
        await this.#persist(state)
        return state
      }
    }
    return await withLock(join(this.#layout.config, 'bootstrap.lock'), async () => this.#execute(channel, options))
  }

  /** The locked bootstrap transaction. */
  async #execute(channel: ReleaseChannel, options: BootstrapRunOptions): Promise<BootstrapState> {
    const startedAt = new Date().toISOString()
    let phase = 'start'
    let status: BootstrapStatus = 'running'
    let platform: PlatformReport | null = null
    let environment: BootstrapState['environment'] = null
    let candidate: BootstrapState['candidate'] = null
    let runtimeChannel: BootstrapState['runtime_channel'] = null
    let tools: Partial<Record<'knowledge' | 'view', BootstrapToolState>> = {}
    let smoke: BootstrapSmoke | null = null
    let lastError: BootstrapState['last_error'] = null
    let onboarding: string | null = null
    let finishedAt: string | null = null
    const steps = initialSteps()
    let lastPersist = 0

    const snapshot = (): BootstrapState => ({
      schema: BOOTSTRAP_SCHEMA,
      schema_version: 1,
      status,
      phase,
      channel,
      runtime_channel: runtimeChannel,
      platform,
      environment,
      candidate,
      tools: { ...tools },
      smoke,
      steps: steps.map(step => ({ ...step })),
      last_error: lastError,
      started_at: startedAt,
      finished_at: finishedAt,
      updated_at: new Date().toISOString(),
      onboarded_at: onboarding,
      evidence: null,
    })
    const commit = async (): Promise<BootstrapState> => {
      const state = snapshot()
      this.#live = state
      await this.#persist(state)
      options.progress?.(state)
      return state
    }
    const patchStep = (id: string, patch: Partial<BootstrapStep>): void => {
      const index = steps.findIndex(step => step.id === id)
      if (index === -1) return
      const current = steps[index]
      if (current === undefined) return
      steps[index] = { ...current, ...patch }
    }
    const beginStep = (id: string, detail: string | null = null): void => {
      patchStep(id, { status: 'running', detail, started_at: new Date().toISOString(), finished_at: null, code: null })
    }
    const finishStep = (id: string, value: BootstrapStepStatus, detail: string | null, code: string | null = null): void => {
      patchStep(id, { status: value, detail, code, finished_at: new Date().toISOString() })
    }
    const mark = (ids: readonly string[], value: BootstrapStepStatus, detail: string): void => {
      for (const id of ids) {
        patchStep(id, { status: value, detail, finished_at: new Date().toISOString() })
      }
    }
    const fail = async (error: unknown): Promise<BootstrapState> => {
      const mapped = mapBootstrapError(error)
      const reportId = this.#reporter === null
        ? null
        : await this.#reporter.capture({
          code: mapped.code,
          area: 'bootstrap',
          phase,
          message: mapped.message,
          detail: {
            channel,
            platform: platform?.target ?? null,
            candidate: candidate?.tag ?? null,
            environment: environment?.id ?? null,
          },
          cause: error,
        }).then(reference => reference.report_id).catch(() => null)
      for (const [index, step] of steps.entries()) {
        if (step.status !== 'running') continue
        steps[index] = { ...step, status: 'failed', detail: mapped.message, code: mapped.code, finished_at: new Date().toISOString() }
      }
      lastError = { ...mapped, report_id: reportId }
      status = 'failed'
      finishedAt = new Date().toISOString()
      const state = snapshot()
      const path = await this.#evidence(state)
      const saved: BootstrapState = { ...state, evidence: path }
      this.#live = saved
      await this.#persist(saved)
      options.progress?.(saved)
      return saved
    }
    const finalize = async (): Promise<BootstrapState> => {
      phase = 'onboard'
      beginStep('onboard')
      onboarding = new Date().toISOString()
      status = Object.values(tools).some(tool => tool.status === 'failed') ? 'degraded' : 'ready'
      finishStep('onboard', 'ok', onboarding)
      finishedAt = new Date().toISOString()
      const state = snapshot()
      await this.#writeOnboarded(state, onboarding)
      const path = await this.#evidence(state)
      const saved: BootstrapState = { ...state, evidence: path }
      this.#live = saved
      await this.#persist(saved)
      options.progress?.(saved)
      return saved
    }

    await commit()
    try {
      phase = 'platform'
      beginStep('platform')
      platform = await detectPlatform(this.#layout.home)
      if (!platform.supported) {
        throw new BootstrapError('bootstrap.platform_unsupported', platform.unsupported_reason ?? `unsupported platform ${platform.target}`)
      }
      if (platform.disk_free_bytes !== null && platform.disk_free_bytes < MINIMUM_BOOTSTRAP_DISK_BYTES) {
        throw new BootstrapError(
          'bootstrap.disk_insufficient',
          `free disk ${platform.disk_free_bytes} is below the required ${MINIMUM_BOOTSTRAP_DISK_BYTES} bytes`,
        )
      }
      finishStep('platform', 'ok', `${platform.target} · glibc ${platform.glibc ?? 'n/a'} · Node ${platform.node} · bwrap ${platform.bwrap.available ? 'yes' : 'no'}`)
      await commit()

      phase = 'home'
      beginStep('home')
      await this.#runtime.ecosystem.cleanupStaging()
      const health = await this.#health()
      const ecosystemStatus = await this.#runtime.ecosystem.status()
      if (health.ok && options.force !== true) {
        environment = environmentOf(health.environment)
        finishStep('home', 'ok', `reusing ${health.environment?.id ?? 'active environment'}`)
        mark(['candidate', 'download', 'activate', 'smoke-runtime'], 'skipped', 'existing verified environment reused')
        runtimeChannel = channel
        tools = toolStateFrom(ecosystemStatus.tools, ['knowledge', 'view'])
        await commit()
        phase = 'tools'
        await this.#installTools(tools, beginStep, finishStep, commit, undefined, false)
        phase = 'smoke'
        smoke = await this.#smokeKnowledge(tools, beginStep, finishStep, commit)
        return await finalize()
      }
      finishStep('home', 'ok', health.ok ? 'forced reinstall' : health.problems.join('; '))
      await commit()

      phase = 'candidate'
      beginStep('candidate')
      const offline = options.offline ?? envOffline()
      let offlineRuntime: { path: string; candidate: ReleaseCandidate } | undefined
      if (offline !== undefined) {
        offlineRuntime = await this.#offlineRuntime(offline, platform.target)
        runtimeChannel = offlineRuntime.candidate.prerelease ? 'beta' : 'stable'
        candidate = {
          source: 'offline',
          tag: offlineRuntime.candidate.tag,
          asset: offlineRuntime.candidate.assetName,
          sha256: offlineRuntime.candidate.assetSha256,
          source_sha: offlineRuntime.candidate.sourceSha,
        }
        finishStep('candidate', 'ok', `offline ${offlineRuntime.candidate.assetName}`)
      } else {
        let found: ReleaseCandidate
        try {
          found = await this.#discoverRuntime(channel, platform.target)
          runtimeChannel = channel
        } catch (error) {
          if (!(error instanceof ReleaseError) || error.code !== 'no_candidate' || channel !== 'stable') throw error
          found = await this.#discoverRuntime('beta', platform.target)
          runtimeChannel = 'beta-fallback'
        }
        candidate = {
          source: 'release',
          tag: found.tag,
          asset: found.assetName,
          sha256: found.assetSha256,
          source_sha: found.sourceSha,
        }
        finishStep('candidate', 'ok', `${found.tag} · ${found.assetName}`)
      }
      await commit()

      phase = 'install'
      beginStep('download', offlineRuntime ? `正在准备离线归档 ${offlineRuntime.candidate.assetName}…` : '正在连接官方发行源下载…')
      await commit()
      const emitLive = (state: BootstrapState): void => {
        this.#live = state
        options.progress?.(state)
      }
      const installed = await this.#runtime.ecosystem.install({
        platform: platform.target,
        ...(offlineRuntime === undefined ? {} : { offlineArchive: offlineRuntime }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        onProgress: (progress) => {
          const total = progress.total
          const detail = total === null
            ? `${progress.received} bytes`
            : `${progress.received}/${total} bytes (${Math.min(100, Math.round((progress.received / total) * 100))}%)`
          patchStep('download', { detail, transfer: { received: progress.received, total } })
          const now = Date.now()
          if (now - lastPersist >= 300) {
            lastPersist = now
            emitLive(snapshot())
          }
        },
        onStage: (stage, detail) => {
          if (stage === 'extract') {
            if (steps.find(step => step.id === 'download')?.status === 'running') {
              finishStep('download', 'ok', steps.find(step => step.id === 'download')?.detail ?? detail ?? null)
            }
            beginStep('activate', `正在解压 ${detail ?? 'Runtime 归档'}…`)
            emitLive(snapshot())
          } else if (stage === 'bundle') {
            patchStep('activate', { status: 'running', detail: `正在下载并装配 Std Bundle（${detail ?? ''}）…` })
            emitLive(snapshot())
          } else if (stage === 'verify') {
            patchStep('activate', { status: 'running', detail: `正在校验 ${detail ?? ''} 二进制与标准库摘要…` })
            emitLive(snapshot())
          } else if (stage === 'activate') {
            patchStep('activate', { status: 'running', detail: `正在原子切换至 ${detail ?? ''}…` })
            emitLive(snapshot())
          }
        },
        smoke: async (context) => {
          if (steps.find(step => step.id === 'download')?.status === 'running') {
            finishStep('download', 'ok', steps.find(step => step.id === 'download')?.detail ?? null)
          }
          if (steps.find(step => step.id === 'activate')?.status === 'running') {
            patchStep('activate', { detail: '校验完成，等待冒烟验证通过后切换…' })
          }
          beginStep('smoke-runtime', '正在执行真实 check / call 验证…')
          await commit()
          smoke = await this.#smokeRuntime(context)
          finishStep('smoke-runtime', 'ok', `验证通过（示例结果 ${smoke.value ?? 'ok'}）`)
        },
      })
      environment = environmentOf(installed.environment)
      finishStep('download', 'ok', installed.candidate.assetName)
      finishStep('activate', 'ok', `${installed.environment.id} · bundle ${installed.environment.bundle.tree_digest}`)
      if (steps.find(step => step.id === 'smoke-runtime')?.status !== 'ok') {
        finishStep('smoke-runtime', 'skipped', 'runtime smoke hook did not run')
      }
      smoke = smoke ?? { analysis_digest: null, run_id: null, value: null, knowledge: null }
      await commit()

      phase = 'tools'
      await this.#installTools(tools, beginStep, finishStep, commit, offline, false)
      phase = 'smoke'
      const knowledgeSmoke = await this.#smokeKnowledge(tools, beginStep, finishStep, commit)
      smoke = { ...(smoke ?? { analysis_digest: null, run_id: null, value: null, knowledge: null }), knowledge: knowledgeSmoke.knowledge }
      return await finalize()
    } catch (error) {
      return await fail(error)
    }
  }

  /** Discover a runtime candidate on the effective channel. */
  async #discoverRuntime(channel: ReleaseChannel, target: string): Promise<ReleaseCandidate> {
    return await discoverRelease('cli', { network: this.#runtime.network, platform: target, channel })
  }

  /** Validate an offline directory and build the runtime candidate. */
  async #offlineRuntime(directory: string, target: string): Promise<{ path: string; candidate: ReleaseCandidate }> {
    const entries = await readdir(directory).catch(() => undefined)
    if (entries === undefined) throw new BootstrapError('bootstrap.offline_missing', `offline directory is not readable: ${directory}`)
    const match = entries
      .flatMap((name) => {
        const identity = parseArchiveIdentity(name)
        return identity !== null && identity.kind === 'cli' && identity.target === target ? [{ name, ...identity }] : []
      })
      .sort((left, right) => compareVersions(right.version, left.version))[0]
    if (match === undefined) {
      throw new BootstrapError('bootstrap.offline_missing', `no runtime archive for ${target} in ${directory}`)
    }
    const path = join(directory, match.name)
    const sha256 = await this.#digestFor(path)
    const info = await stat(path)
    return {
      path,
      candidate: offlineCandidate({
        archive: path,
        assetName: match.name,
        sha256,
        size: info.size,
        version: match.version,
        kind: 'cli',
        target,
      }),
    }
  }

  /** Read a sidecar digest, or hash the archive when no sidecar exists. */
  async #digestFor(path: string): Promise<string> {
    const sidecar = await readFile(`${path}.sha256`, 'utf8').then(
      text => /([0-9a-fA-F]{64})/.exec(text)?.[1]?.toLowerCase() ?? '',
      () => '',
    )
    if (sidecar !== '') return sidecar
    return createHash('sha256').update(await readFile(path)).digest('hex')
  }

  /** Find one Tool archive in the offline directory. */
  async #offlineTool(directory: string, component: 'knowledge' | 'view', target: string): Promise<{ path: string; candidate: ReleaseCandidate } | undefined> {
    const entries = await readdir(directory).catch(() => [] as string[])
    const match = entries
      .flatMap((name) => {
        const identity = parseArchiveIdentity(name)
        return identity !== null && identity.kind === component && identity.target === target ? [{ name, ...identity }] : []
      })
      .sort((left, right) => compareVersions(right.version, left.version))[0]
    if (match === undefined) return undefined
    const path = join(directory, match.name)
    const info = await stat(path)
    return {
      path,
      candidate: offlineCandidate({
        archive: path,
        assetName: match.name,
        sha256: await this.#digestFor(path),
        size: info.size,
        version: match.version,
        kind: component,
        target,
      }),
    }
  }

  /** Install the default CLI Tools, recording each real outcome. */
  async #installTools(
    tools: Partial<Record<'knowledge' | 'view', BootstrapToolState>>,
    beginStep: (id: string, detail?: string | null) => void,
    finishStep: (id: string, status: BootstrapStepStatus, detail: string | null, code?: string | null) => void,
    commit: () => Promise<BootstrapState>,
    offline?: string | undefined,
    force = false,
  ): Promise<void> {
    beginStep('tools')
    await commit()
    const directory = offline ?? envOffline()
    const target = (await detectPlatform(this.#layout.home)).target
    let marketError: string | null = null
    let market: Awaited<ReturnType<MarketIndexService['refresh']>> | null = null
    let marketAttempted = false
    const ensureMarket = async (): Promise<Awaited<ReturnType<MarketIndexService['refresh']>> | null> => {
      if (!marketAttempted) {
        marketAttempted = true
        try {
          market = await this.#runtime.market.refresh()
        } catch (error) {
          marketError = error instanceof Error ? error.message : String(error)
        }
      }
      return market
    }
    for (const component of ['knowledge', 'view'] as const) {
      if (!force && tools[component]?.installed === true && tools[component]?.status === 'ok') continue
      try {
        if (directory !== undefined) {
          const local = await this.#offlineTool(directory, component, target)
          if (local === undefined) {
            tools[component] = {
              command: component, installed: false, version: null, tag: null,
              status: 'skipped', code: 'bootstrap.offline_tool_missing',
              detail: `offline directory has no ${component} archive for ${target}`,
            }
            await commit()
            continue
          }
          const installed = await this.#installToolWithRetry(component, local)
          tools[component] = {
            command: installed.command, installed: true, version: installed.version, tag: installed.tag,
            status: 'ok', code: null, detail: `${installed.tag} · ${installed.sourceSha ?? 'source sha unknown'}`,
          }
        } else {
          try {
            const installed = await this.#installToolWithRetry(component, undefined)
            tools[component] = {
              command: installed.command, installed: true, version: installed.version, tag: installed.tag,
              status: 'ok', code: null, detail: `${installed.tag} · ${installed.sourceSha ?? 'source sha unknown'}`,
            }
          } catch (directError) {
            if (directError instanceof ReleaseError && (directError.code === 'no_candidate' || directError.code === 'no_asset')) {
              tools[component] = {
                command: component, installed: false, version: null, tag: null,
                status: 'skipped', code: 'bootstrap.tool_unavailable',
                detail: directError.message,
              }
            } else {
              const currentMarket = await ensureMarket()
              if (marketError === null && currentMarket !== null) {
                const entry = currentMarket.entries.find(candidate => (
                  candidate.kind === 'tool' && (candidate.id === `marqdo-${component}` || candidate.manifest.tools.includes(component))
                ))
                if (entry === undefined) throw directError
                const installed = await this.#installMarketToolWithRetry(entry.key)
                tools[component] = {
                  command: installed.command ?? component, installed: true, version: installed.active_version ?? entry.version,
                  tag: installed.active_version ?? entry.version, status: 'ok', code: null,
                  detail: `${entry.version} · ${entry.source_sha ?? 'source sha unknown'} · ${entry.source_label}`,
                }
              } else {
                throw directError
              }
            }
          }
        }
      } catch (error) {
        const mapped = mapBootstrapError(error)
        tools[component] = {
          command: component, installed: false, version: null, tag: null,
          status: 'failed', code: mapped.code, detail: mapped.message,
        }
      }
      await commit()
    }
    const failed = Object.values(tools).filter(tool => tool.status === 'failed')
    const skipped = Object.values(tools).filter(tool => tool.status === 'skipped')
    const detail = Object.values(tools).map(tool => `${tool.command}=${tool.status}`).join(' · ')
    finishStep('tools', failed.length > 0 ? 'failed' : skipped.length > 0 ? 'skipped' : 'ok', detail, failed[0]?.code ?? skipped[0]?.code ?? null)
  }

  /** Install one Tool, retrying one transient network/5xx failure. */
  async #installToolWithRetry(
    component: 'knowledge' | 'view',
    local: { path: string; candidate: ReleaseCandidate } | undefined,
  ): Promise<{ command: string; tag: string; version: string | null; sourceSha: string | null }> {
    let lastError: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.#runtime.ecosystem.installToolFromRelease(
          component,
          local === undefined ? {} : { offlineArchive: local },
        )
      } catch (error) {
        lastError = error
        const code = mapBootstrapError(error).code
        const retryable = /(timeout|connect_refused|connection_reset|dns_failed|http_5\d\d|proxy_)/.test(code)
        if (attempt === 1 || !retryable) throw error
        await new Promise(resolve => setTimeout(resolve, 500))
      }
    }
    throw lastError
  }

  /** Install one Tool through the market capability store, retrying a transient failure. */
  async #installMarketToolWithRetry(key: string): Promise<CapabilityView> {
    let lastError: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const installed = await this.#runtime.capabilities.install(key)
        return installed.capability
      } catch (error) {
        lastError = error
        const code = mapBootstrapError(error).code
        const retryable = /(timeout|connect_refused|connection_reset|dns_failed|http_5\d\d|proxy_)/.test(code)
        if (attempt === 1 || !retryable) throw error
        await new Promise(resolve => setTimeout(resolve, 500))
      }
    }
    throw lastError
  }

  /** Real check/call smoke against the extracted candidate, before activation. */
  async #smokeRuntime(context: InstallSmokeContext): Promise<BootstrapSmoke> {
    const workspace = join(this.#layout.tmp, `bootstrap-smoke-${randomBytes(6).toString('hex')}`)
    await mkdir(workspace, { recursive: true, mode: 0o700 })
    try {
      await writeFile(join(workspace, 'smoke.mq.md'), SMOKE_DOCUMENT, { mode: 0o600 })
      const cli = new MarqdoCli({
        bin: context.cli,
        workspace,
        tmp: join(workspace, '.tmp'),
        version: context.version,
        sourceSha: context.sourceSha ?? undefined,
      })
      const checked = await cli.check('smoke.mq.md', { timeoutMs: 60_000 })
      const fn = checked.analysis.functions.find(candidate => candidate.localName === '阶乘')
      if (fn === undefined) throw new BootstrapError('bootstrap.smoke_failed', 'Analysis 3 did not report the smoke function')
      const name = fn.namespace === null ? fn.localName : `${fn.namespace}.${fn.localName}`
      const executed = await cli.execute({
        relativePath: 'smoke.mq.md',
        action: 'call',
        functionName: name,
        args: ['n=5'],
        mode: 'pure',
        expectedAnalysisDigest: checked.analysis.digest,
        limits: { timeoutMs: 60_000 },
      })
      if (executed.observation.status !== 'completed' || executed.observation.violations.length > 0) {
        throw new BootstrapError(
          'bootstrap.smoke_failed',
          `smoke call ended ${executed.observation.status}: ${executed.observation.violations.join('; ') || 'no violation detail'}`,
        )
      }
      const value = executed.observation.value
      const decimal = typeof value === 'object' && value !== null && typeof (value as { decimal?: unknown }).decimal === 'string'
        ? (value as { decimal: string }).decimal
        : null
      if (decimal !== '120') {
        throw new BootstrapError('bootstrap.smoke_failed', `smoke call returned ${String(decimal)}, expected 120`)
      }
      return { analysis_digest: checked.analysis.digest, run_id: executed.observation.runId ?? null, value: decimal, knowledge: null }
    } finally {
      await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** Real knowledge compile/query smoke against the active environment. */
  async #smokeKnowledge(
    tools: Partial<Record<'knowledge' | 'view', BootstrapToolState>>,
    beginStep: (id: string, detail?: string | null) => void,
    finishStep: (id: string, status: BootstrapStepStatus, detail: string | null, code?: string | null) => void,
    commit: () => Promise<BootstrapState>,
  ): Promise<BootstrapSmoke> {
    beginStep('smoke-knowledge')
    await commit()
    if (tools.knowledge?.installed !== true) {
      finishStep('smoke-knowledge', 'skipped', 'knowledge Tool is not installed; locator mode is disclosed', 'bootstrap.knowledge_locator')
      return { analysis_digest: null, run_id: null, value: null, knowledge: null }
    }
    const collection = await this.#runtime.knowledge.create({ name: `bootstrap smoke ${Date.now()} ${randomBytes(3).toString('hex')}` })
    try {
      const imported = await this.#runtime.knowledge.import({
        collection: collection.id,
        contents: [{ filename: 'bootstrap-smoke.md', content: KNOWLEDGE_SMOKE }],
      })
      if (imported.rejected.length > 0) {
        throw new BootstrapError('bootstrap.knowledge_failed', `knowledge import rejected: ${imported.rejected.map(item => item.reason).join('; ')}`)
      }
      const index = await this.#runtime.knowledge.compile(collection.id)
      const result = await this.#runtime.knowledge.search({ query: '引导验证', collections: [collection.id], limit: 3 })
      if (index.mode !== 'compiled' || !result.index_current || result.hits.length === 0) {
        throw new BootstrapError(
          'bootstrap.knowledge_failed',
          `knowledge smoke: mode=${index.mode} current=${String(result.index_current)} hits=${result.hits.length}`,
        )
      }
      finishStep('smoke-knowledge', 'ok', `mode=${result.mode} · hits=${result.hits.length}`)
      return { analysis_digest: null, run_id: null, value: null, knowledge: { mode: result.mode, hits: result.hits.length } }
    } finally {
      await this.#runtime.knowledge.delete(collection.id).catch(() => undefined)
    }
  }

  /** Write the product-onboarded marker and the private bootstrap config. */
  async #writeOnboarded(state: BootstrapState, onboardedAt: string): Promise<void> {
    const marker = {
      schema: PRODUCT_SCHEMA,
      schema_version: 1,
      product: 'marqdo-harness',
      command: 'mqdh',
      app_version: APP_VERSION,
      onboarded_at: onboardedAt,
      channel: state.channel,
      environment: state.environment?.id ?? null,
    }
    await writeJsonAtomic(join(this.#layout.config, 'product.json'), marker)
  }

  /** Build the doctor report from real state. */
  async doctor(): Promise<DoctorReport> {
    const platform = await detectPlatform(this.#layout.home)
    const ecosystemStatus = await this.#runtime.ecosystem.status()
    const state = await this.state()
    const audit = await this.#runtime.network.recentAudit(10)
    const environment = ecosystemStatus.current
    const checks: DoctorCheck[] = []
    checks.push({
      id: 'platform',
      status: platform.supported ? 'ok' : 'fail',
      detail: platform.supported ? platform.target : platform.unsupported_reason ?? 'unsupported',
    })
    const diskOk = platform.disk_free_bytes === null || platform.disk_free_bytes >= MINIMUM_BOOTSTRAP_DISK_BYTES
    checks.push({
      id: 'disk',
      status: diskOk ? 'ok' : 'fail',
      detail: `${platform.disk_free_bytes ?? 'unknown'} free; ${MINIMUM_BOOTSTRAP_DISK_BYTES} required`,
    })
    const cliPath = environment === null ? null : join(this.#layout.environments, environment.id, environment.cli_path)
    checks.push({
      id: 'runtime',
      status: cliPath !== null && await executable(cliPath) ? 'ok' : 'fail',
      detail: environment === null ? 'no active environment' : `active ${environment.id}`,
    })
    const protocols = environment?.protocols ?? {}
    const protocolOk = protocols.analysis === 3 && protocols.observation === 1
    checks.push({
      id: 'protocols',
      status: environment === null ? 'fail' : protocolOk ? 'ok' : 'fail',
      detail: `analysis=${String(protocols.analysis ?? 'n/a')} observation=${String(protocols.observation ?? 'n/a')}`,
    })
    const knowledge = ecosystemStatus.tools.find(tool => tool.command === 'knowledge')
    checks.push({
      id: 'knowledge',
      status: knowledge === undefined ? 'warn' : 'ok',
      detail: knowledge === undefined ? 'knowledge Tool missing; locator mode only' : `knowledge ${knowledge.version ?? 'unknown version'}`,
    })
    checks.push({
      id: 'network',
      status: 'ok',
      detail: `authority ${this.#runtime.network.config.releaseAuthority}; offline=${String(this.#runtime.network.config.offline)}`,
    })
    checks.push({
      id: 'bootstrap',
      status: state.status === 'ready' ? 'ok' : state.status === 'never' || state.status === 'degraded' ? 'warn' : 'fail',
      detail: `${state.status} · phase ${state.phase}`,
    })
    if (state.last_error !== null) {
      checks.push({ id: 'last-error', status: 'warn', detail: `${state.last_error.code}: ${state.last_error.message}` })
    }
    const overall = checks.some(check => check.status === 'fail') ? 'fail' : checks.some(check => check.status !== 'ok') ? 'warn' : 'ok'
    return {
      schema: 'marqdo.mqdh.doctor',
      schema_version: 1,
      generated_at: new Date().toISOString(),
      app: { version: APP_VERSION, install_root: resolveInstallRoot() },
      platform,
      disk: { free_bytes: platform.disk_free_bytes, required_bytes: MINIMUM_BOOTSTRAP_DISK_BYTES, ok: diskOk },
      network: {
        offline: this.#runtime.network.config.offline,
        release_authority: this.#runtime.network.config.releaseAuthority,
        issue_endpoint: this.#runtime.network.config.issueEndpoint,
        proxy_https: this.#runtime.network.config.proxy.https !== null,
        proxy_http: this.#runtime.network.config.proxy.http !== null,
        no_proxy_entries: this.#runtime.network.config.proxy.noProxy.length,
        mirrors: Object.entries(this.#runtime.network.config.mirrors).map(([purpose, base]) => `${purpose}=${String(base)}`),
        recent_egress: audit.map(entry => ({
          at: entry.at, purpose: entry.purpose, authority: entry.authority,
          status: entry.status, outcome: entry.outcome, mirror: entry.mirror,
        })),
      },
      runtime: {
        installed: ecosystemStatus.runtime.installed,
        version: ecosystemStatus.runtime.version,
        path: ecosystemStatus.runtime.path,
        bundle_digest: ecosystemStatus.std.digest,
        protocols,
        tools: ecosystemStatus.tools.map(tool => ({ command: tool.command, version: tool.version })),
      },
      bootstrap: { status: state.status, phase: state.phase, onboarded: state.onboarded_at !== null },
      last_error: state.last_error,
      checks,
      overall,
    }
  }

  /** Rebuild derived state without deleting user knowledge or the active runtime. */
  async repair(): Promise<RepairReport> {
    return await withLock(join(this.#layout.config, 'bootstrap.lock'), async () => {
      const removed = await this.#runtime.ecosystem.cleanupStaging()
      const health = await this.#health()
      const knowledge: { collection: string; ok: boolean; detail: string }[] = []
      for (const collection of await this.#runtime.knowledge.collections()) {
        if (!collection.enabled) continue
        try {
          const index = await this.#runtime.knowledge.compile(collection.id)
          knowledge.push({ collection: collection.id, ok: true, detail: `${index.mode} · ${index.note}` })
        } catch (error) {
          knowledge.push({ collection: collection.id, ok: false, detail: error instanceof Error ? error.message : String(error) })
        }
      }
      const state = await this.#load()
      const repaired: BootstrapState = {
        ...state,
        status: health.ok ? (state.status === 'never' ? 'ready' : state.status) : 'failed',
        environment: health.environment === null ? null : environmentOf(health.environment),
        updated_at: new Date().toISOString(),
        last_error: health.ok
          ? state.last_error
          : { code: 'bootstrap.repair_required', message: `runtime is not usable: ${health.problems.join('; ')}`, report_id: null },
      }
      await this.#persist(repaired)
      return {
        schema: 'marqdo.mqdh.repair',
        schema_version: 1,
        generated_at: new Date().toISOString(),
        status: health.ok ? 'repaired' : 'needs_install',
        staging_removed: removed,
        environment: { id: health.environment?.id ?? null, healthy: health.ok, problems: health.problems },
        knowledge,
        notes: health.ok ? [] : ['run `mqdh bootstrap` to install a verified runtime'],
      }
    })
  }
}

/** Map any bootstrap failure into a stable code and bounded message. */
function mapBootstrapError(error: unknown): { code: string; message: string } {
  if (error instanceof BootstrapError) return { code: error.code, message: error.message }
  if (error instanceof ReleaseError) return { code: `bootstrap.${error.code}`, message: error.message }
  if (error instanceof NetworkError) return { code: `bootstrap.network_${error.code}`, message: error.message }
  if (error instanceof EcosystemError) return { code: 'bootstrap.install_failed', message: error.message }
  if (error instanceof KnowledgeError) return { code: 'bootstrap.knowledge_failed', message: error.message }
  return { code: 'bootstrap.failed', message: error instanceof Error ? error.message : String(error) }
}

/** Project an environment manifest into the persisted state shape. */
function environmentOf(environment: EnvironmentManifest | null): BootstrapState['environment'] {
  if (environment === null) return null
  return {
    id: environment.id,
    version: environment.version,
    source_sha: environment.source_sha,
    bundle_digest: environment.bundle.tree_digest,
    tag: environment.tag,
  }
}

/** Project installed tools into bootstrap tool state. */
function toolStateFrom(
  tools: readonly { command: string; version: string | null }[],
  wanted: readonly ('knowledge' | 'view')[],
): Partial<Record<'knowledge' | 'view', BootstrapToolState>> {
  const result: Partial<Record<'knowledge' | 'view', BootstrapToolState>> = {}
  for (const command of wanted) {
    const tool = tools.find(candidate => candidate.command === command)
    result[command] = tool === undefined
      ? { command, installed: false, version: null, tag: null, status: 'skipped', code: 'bootstrap.tool_missing', detail: 'not installed' }
      : { command, installed: true, version: tool.version, tag: null, status: 'ok', code: null, detail: tool.version ?? 'installed' }
  }
  return result
}
