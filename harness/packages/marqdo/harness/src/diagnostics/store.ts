/**
 * Local diagnostic reports and explicit issue submission.
 *
 * Capture always writes a private, redacted report first. Submission is a
 * separate user action that previews the exact text, requires a token stored in
 * the private credential file, validates the target repository through the API,
 * deduplicates by fingerprint for 24 hours and rate-limits per user. Nothing is
 * sent in the background.
 *
 * @module @marqdo/mqdh-harness/diagnostics/store
 */

import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { assertWithin, readJson, writeJsonAtomic, writeFileAtomic } from '../core/fsx.ts'
import type { MdhLayout } from '../core/home.ts'
import { NetworkError } from '../network/client.ts'
import type { EgressClient } from '../network/client.ts'
import { targetTriple } from '../platform/detect.ts'
import { APP_VERSION } from '../version.ts'
import { repositoryForArea } from './contract.ts'
import type { DiagnosticArea, DiagnosticCapture, DiagnosticReportRef, DiagnosticsSink } from './contract.ts'
import { redactText, redactValue } from './redact.ts'

/** Report schema. */
export const REPORT_SCHEMA = 'marqdo.mqdh.report'

/** Index schema. */
export const REPORT_INDEX_SCHEMA = 'marqdo.mqdh.report-index'

/** Credential file schema. */
export const CREDENTIALS_SCHEMA = 'marqdo.mqdh.credentials'

/** Stable identity included in every report. */
export interface DiagnosticIdentity {
  readonly app: { readonly name: 'marqdo-harness'; readonly version: string; readonly source_sha: string | null }
  readonly platform: { readonly target: string; readonly os: string; readonly node: string }
  readonly runtime: {
    readonly installed: boolean
    readonly version: string | null
    readonly source_sha: string | null
    readonly bundle_digest: string | null
    readonly protocols: Readonly<Record<string, unknown>>
  }
  readonly tools: readonly { readonly command: string; readonly version: string | null }[]
  readonly environment_id: string | null
}

/** One report file. */
export interface DiagnosticReport {
  readonly schema: typeof REPORT_SCHEMA
  readonly schema_version: 1
  readonly report_id: string
  readonly created_at: string
  readonly updated_at: string
  readonly fingerprint: string
  readonly occurrences: number
  readonly identity: DiagnosticIdentity
  readonly error: {
    readonly code: string
    readonly area: DiagnosticArea
    readonly phase: string
    readonly message: string
    readonly cause_chain: readonly string[]
  }
  readonly detail: unknown
  readonly reproduction: {
    readonly command: string | null
    readonly steps: readonly string[]
    readonly fixture: string | null
  }
  readonly evidence: {
    readonly run_id: string | null
    readonly analysis_digest: string | null
    readonly asset_sha256: string | null
  }
  readonly redaction: { readonly applied: boolean; readonly fields_removed: readonly string[]; readonly user_edits: boolean }
  readonly target: { readonly repository: string; readonly reason: string }
  readonly attachments: readonly { readonly name: string; readonly size: number; readonly sha256: string }[]
  readonly status: 'local' | 'queued' | 'submitted'
  readonly issue: { readonly url: string; readonly submitted_at: string; readonly comment_of: string | null } | null
}

/** One index entry. */
export interface ReportIndexEntry {
  readonly report_id: string
  readonly fingerprint: string
  readonly created_at: string
  readonly last_occurrence: string
  readonly occurrences: number
  readonly status: 'local' | 'queued' | 'submitted'
  readonly repository: string
  readonly issue_url: string | null
  readonly submitted_at: string | null
}

/** Persisted index. */
interface ReportIndex {
  readonly schema: typeof REPORT_INDEX_SCHEMA
  readonly schema_version: 1
  readonly reports: ReportIndexEntry[]
  /** Submission timestamps (epoch ms) used for the hourly limit. */
  readonly submissions: number[]
}

/** Submission options. */
export interface SubmitOptions {
  /** Must be exactly true; submission is never implicit. */
  readonly confirm: boolean
  /** Override the suggested repository (`owner/name`). */
  readonly repository?: string | undefined
  readonly title?: string | undefined
  readonly body?: string | undefined
  /** Attachment names from the report; only these files are uploaded. */
  readonly attachments?: readonly string[] | undefined
  /** Token override; by default the private credential store is read. */
  readonly token?: string | undefined
  /** Queue locally instead of sending. */
  readonly offline?: boolean | undefined
}

/** Submission result. */
export interface SubmitResult {
  readonly report_id: string
  readonly status: 'submitted' | 'queued' | 'deduplicated'
  readonly repository: string
  readonly issue_url: string | null
  readonly comment: boolean
  readonly attachments_uploaded: readonly string[]
  readonly attachment_errors: readonly string[]
}

/** Diagnostics failure with a stable code. */
export class DiagnosticError extends Error {
  override name = 'DiagnosticError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Default dedupe window. */
export const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000

/** Default hourly submission limit. */
export const SUBMISSION_LIMIT_PER_HOUR = 5

/** Default retained report count. */
export const MAX_REPORTS = 200

/** Normalize a message so only stable content participates in the fingerprint. */
function normalizeMessage(message: string): string {
  return message
    .toLowerCase()
    .replace(/[0-9a-f]{12,}/g, '<hex>')
    .replace(/\d+/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 512)
}

/** Build the canonical fingerprint for one failure. */
export function fingerprintOf(input: {
  code: string
  area: string
  phase: string
  message: string
  identity: DiagnosticIdentity
}): string {
  const material = [
    input.code, input.area, input.phase, normalizeMessage(input.message),
    input.identity.app.version, input.identity.runtime.version ?? 'none',
    input.identity.platform.target,
  ].join('|')
  return createHash('sha256').update(material).digest('hex').slice(0, 32)
}

/** Whether a value is a safe report id. */
function safeId(value: string): boolean {
  return /^[0-9A-Za-z][0-9A-Za-z._-]{0,127}$/.test(value) && !value.includes('..')
}

/** Build a MIME multipart body for one attachment upload. */
function multipartFile(field: string, filename: string, bytes: Buffer, contentType = 'application/octet-stream'): { body: Buffer; contentType: string } {
  const boundary = `----mqdh${randomBytes(12).toString('hex')}`
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename.replace(/"/g, '')}"\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`,
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  return { body: Buffer.concat([head, bytes, tail]), contentType: `multipart/form-data; boundary=${boundary}` }
}

/** The diagnostics store. */
export class DiagnosticsStore implements DiagnosticsSink {
  readonly #layout: MdhLayout
  readonly #network: EgressClient
  readonly #identity: () => Promise<DiagnosticIdentity>
  readonly #workspace: () => string | undefined
  readonly #dedupeWindowMs: number
  readonly #limitPerHour: number
  readonly #maxReports: number

  constructor(options: {
    layout: MdhLayout
    network: EgressClient
    identity: () => Promise<DiagnosticIdentity>
    workspace?: (() => string | undefined) | undefined
    dedupeWindowMs?: number | undefined
    limitPerHour?: number | undefined
    maxReports?: number | undefined
  }) {
    this.#layout = options.layout
    this.#network = options.network
    this.#identity = options.identity
    this.#workspace = options.workspace ?? (() => undefined)
    this.#dedupeWindowMs = options.dedupeWindowMs ?? DEDUPE_WINDOW_MS
    this.#limitPerHour = options.limitPerHour ?? SUBMISSION_LIMIT_PER_HOUR
    this.#maxReports = options.maxReports ?? MAX_REPORTS
  }

  /** Reports directory. */
  get root(): string {
    return join(this.#layout.evidence, 'reports')
  }

  /** Report directory for one id. */
  #reportDir(reportId: string): string {
    if (!safeId(reportId)) throw new DiagnosticError('invalid_report_id', `invalid report id: ${reportId}`)
    return join(this.root, reportId)
  }

  /** Identity used for reports; a failure falls back to bounded local facts. */
  async #captureIdentity(): Promise<DiagnosticIdentity> {
    try {
      return await this.#identity()
    } catch {
      return {
        app: { name: 'marqdo-harness', version: APP_VERSION, source_sha: null },
        platform: { target: targetTriple(), os: process.platform, node: process.version },
        runtime: { installed: false, version: null, source_sha: null, bundle_digest: null, protocols: {} },
        tools: [],
        environment_id: null,
      }
    }
  }

  /** Read the index, returning an empty one when absent or invalid. */
  async #index(): Promise<ReportIndex> {
    const raw = await readJson<Partial<ReportIndex>>(join(this.root, 'index.json'))
    if (raw === undefined || raw.schema !== REPORT_INDEX_SCHEMA || raw.schema_version !== 1 || !Array.isArray(raw.reports)) {
      return { schema: REPORT_INDEX_SCHEMA, schema_version: 1, reports: [], submissions: [] }
    }
    return {
      schema: REPORT_INDEX_SCHEMA,
      schema_version: 1,
      reports: raw.reports,
      submissions: Array.isArray(raw.submissions) ? raw.submissions.filter(value => typeof value === 'number') : [],
    }
  }

  /** Persist the index. */
  async #writeIndex(index: ReportIndex): Promise<void> {
    const reports = [...index.reports]
      .sort((left, right) => right.last_occurrence.localeCompare(left.last_occurrence))
      .slice(0, this.#maxReports)
    await writeJsonAtomic(join(this.root, 'index.json'), { ...index, reports })
  }

  /** Capture one failure and persist a redacted report. */
  async capture(input: DiagnosticCapture): Promise<DiagnosticReportRef> {
    const identity = await this.#captureIdentity()
    const workspace = this.#workspace()
    const context = { home: this.#layout.home, workspace, secrets: [] as string[] }
    const message = redactText(input.message, context)
    const causes: string[] = []
    let cause: unknown = input.cause
    for (let depth = 0; depth < 5 && cause !== undefined; depth++) {
      if (!(cause instanceof Error)) break
      causes.push(redactText(cause.message, context).text)
      cause = cause.cause
    }
    const redactedDetail = input.detail === undefined
      ? { value: undefined, fields_removed: [] as string[] }
      : redactValue(input.detail, context)
    const removed = [...new Set([...message.fields_removed, ...redactedDetail.fields_removed])]
    const fingerprint = fingerprintOf({
      code: input.code, area: input.area, phase: input.phase, message: message.text, identity,
    })
    const now = new Date().toISOString()
    const index = await this.#index()
    const existing = index.reports.find(entry => entry.fingerprint === fingerprint
      && Date.now() - Date.parse(entry.last_occurrence) < this.#dedupeWindowMs)
    if (existing !== undefined) {
      const occurrences = existing.occurrences + 1
      const updated: ReportIndexEntry = { ...existing, occurrences, last_occurrence: now }
      const reports = index.reports.map(entry => entry.report_id === existing.report_id ? updated : entry)
      try {
        await this.#writeIndex({ ...index, reports })
        const report = await this.read(existing.report_id)
        if (report !== null) {
          await writeJsonAtomic(join(this.#reportDir(existing.report_id), 'report.json'), { ...report, occurrences, updated_at: now })
        }
        return { report_id: existing.report_id, fingerprint, duplicate_of: existing.report_id, occurrences, persisted: true }
      } catch {
        return { report_id: existing.report_id, fingerprint, duplicate_of: existing.report_id, occurrences, persisted: false }
      }
    }
    const reportId = `${now.replace(/[:.]/g, '-').replace('T', '-').slice(0, 19)}-${fingerprint.slice(0, 8)}`
    const target = {
      repository: repositoryForArea(input.area, input.subject),
      reason: `${input.area} failures are owned by ${repositoryForArea(input.area, input.subject)}`,
    }
    const report: DiagnosticReport = {
      schema: REPORT_SCHEMA,
      schema_version: 1,
      report_id: reportId,
      created_at: now,
      updated_at: now,
      fingerprint,
      occurrences: 1,
      identity,
      error: {
        code: input.code,
        area: input.area,
        phase: input.phase,
        message: message.text,
        cause_chain: causes,
      },
      detail: redactedDetail.value ?? null,
      reproduction: { command: null, steps: [], fixture: null },
      evidence: { run_id: null, analysis_digest: null, asset_sha256: null },
      redaction: { applied: removed.length > 0, fields_removed: removed, user_edits: false },
      target,
      attachments: [],
      status: 'local',
      issue: null,
    }
    try {
      const directory = this.#reportDir(reportId)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await writeJsonAtomic(join(directory, 'report.json'), report)
      await writeFileAtomic(join(directory, 'summary.md'), summaryOf(report), 0o600)
      await mkdir(join(directory, 'attachments'), { recursive: true, mode: 0o700 })
      await this.#writeIndex({
        ...index,
        reports: [...index.reports, {
          report_id: reportId, fingerprint, created_at: now, last_occurrence: now, occurrences: 1,
          status: 'local', repository: target.repository, issue_url: null, submitted_at: null,
        }],
      })
      return { report_id: reportId, fingerprint, duplicate_of: null, occurrences: 1, persisted: true }
    } catch {
      return { report_id: reportId, fingerprint, duplicate_of: null, occurrences: 1, persisted: false }
    }
  }

  /** List recent reports. */
  async list(limit = 50): Promise<ReportIndexEntry[]> {
    const index = await this.#index()
    return [...index.reports]
      .sort((left, right) => right.last_occurrence.localeCompare(left.last_occurrence))
      .slice(0, Math.max(1, limit))
  }

  /** Read one report. */
  async read(reportId: string): Promise<DiagnosticReport | null> {
    const directory = this.#reportDir(reportId)
    const report = await readJson<DiagnosticReport>(join(directory, 'report.json'))
    return report !== undefined && report.schema === REPORT_SCHEMA ? report : null
  }

  /** Preview the exact title and body that would be sent. */
  async preview(reportId: string, repository?: string): Promise<{
    report: DiagnosticReport
    repository: string
    title: string
    body: string
  }> {
    const report = await this.read(reportId)
    if (report === null) throw new DiagnosticError('unknown_report', `unknown report: ${reportId}`)
    return {
      report,
      repository: repository ?? report.target.repository,
      title: this.#defaultTitle(report),
      body: this.#defaultBody(report),
    }
  }

  /** Remove one local report. A submitted issue is not retracted. */
  async delete(reportId: string): Promise<void> {
    await rm(this.#reportDir(reportId), { recursive: true, force: true })
    const index = await this.#index()
    await this.#writeIndex({ ...index, reports: index.reports.filter(entry => entry.report_id !== reportId) })
  }

  /** Export one report bundle (report, summary and attachments). */
  async export(reportId: string, destination: string): Promise<{ path: string; files: string[] }> {
    const report = await this.read(reportId)
    if (report === null) throw new DiagnosticError('unknown_report', `unknown report: ${reportId}`)
    const target = resolve(destination)
    await mkdir(target, { recursive: true, mode: 0o700 })
    const source = this.#reportDir(reportId)
    const files: string[] = []
    for (const name of ['report.json', 'summary.md']) {
      await copyFile(join(source, name), join(target, name), constants.COPYFILE_EXCL)
      files.push(name)
    }
    const attachments = await readdir(join(source, 'attachments')).catch(() => [] as string[])
    for (const name of attachments) {
      if (!safeId(name)) continue
      await copyFile(join(source, 'attachments', name), join(target, name), constants.COPYFILE_EXCL)
      files.push(name)
    }
    return { path: target, files }
  }

  /** Queue one report for a later explicit submission. */
  async queue(reportId: string): Promise<DiagnosticReport> {
    const report = await this.read(reportId)
    if (report === null) throw new DiagnosticError('unknown_report', `unknown report: ${reportId}`)
    const updated: DiagnosticReport = { ...report, status: 'queued', updated_at: new Date().toISOString() }
    await writeJsonAtomic(join(this.#reportDir(reportId), 'report.json'), updated)
    const index = await this.#index()
    await this.#writeIndex({
      ...index,
      reports: index.reports.map(entry => entry.report_id === reportId ? { ...entry, status: 'queued' } : entry),
    })
    return updated
  }

  /** Store a Gitea token in the private credential file. */
  async saveToken(token: string): Promise<void> {
    const value = token.trim()
    if (value.length < 8) throw new DiagnosticError('token_invalid', 'token is too short')
    await writeJsonAtomic(join(this.#layout.config, 'credentials.json'), {
      schema: CREDENTIALS_SCHEMA,
      schema_version: 1,
      gitea: { token: value },
    })
  }

  /** Whether a submission token is available (never returns it). */
  async hasToken(): Promise<boolean> {
    return (await this.#token()) !== null
  }

  /** Resolve the token from the environment then the private credential file. */
  async #token(): Promise<string | null> {
    const fromEnv = process.env.MQDH_GITEA_TOKEN?.trim()
    if (fromEnv !== undefined && fromEnv !== '') return fromEnv
    const record = await readJson<{ gitea?: { token?: unknown } }>(join(this.#layout.config, 'credentials.json'))
    const token = record?.gitea?.token
    return typeof token === 'string' && token !== '' ? token : null
  }

  /** Build the default issue title. */
  #defaultTitle(report: DiagnosticReport): string {
    const message = report.error.message.replace(/\s+/g, ' ').trim().slice(0, 120)
    return `[${report.error.area}] ${report.error.code}: ${message}`
  }

  /** Build the default issue body. */
  #defaultBody(report: DiagnosticReport): string {
    const identity = report.identity
    return [
      '## 现象与预期',
      '',
      `- 错误码: \`${report.error.code}\``,
      `- 阶段: \`${report.error.phase}\``,
      `- 现象: ${report.error.message}`,
      '- 预期: 操作完成并给出可核对的成功或明确的拒绝原因。',
      '',
      '## 已核实身份',
      '',
      `- 应用: marqdo-harness ${identity.app.version} (source ${identity.app.source_sha ?? 'unknown'})`,
      `- 平台: ${identity.platform.target} / Node ${identity.platform.node}`,
      `- 运行时: ${identity.runtime.version ?? 'not installed'} (source ${identity.runtime.source_sha ?? 'unknown'})`,
      `- Bundle: ${identity.runtime.bundle_digest ?? 'unknown'}`,
      `- 环境: ${identity.environment_id ?? 'none'}`,
      `- Tool: ${identity.tools.map(tool => `${tool.command}@${tool.version ?? 'unknown'}`).join(', ') || 'none'}`,
      '',
      '## 最小复现与证据',
      '',
      `- 本地报告: \`${report.report_id}\` (fingerprint ${report.fingerprint})`,
      `- 复现命令: ${report.reproduction.command ?? 'not recorded'}`,
      `- run_id: ${report.evidence.run_id ?? 'n/a'}`,
      `- analysis digest: ${report.evidence.analysis_digest ?? 'n/a'}`,
      '',
      '## 责任边界',
      '',
      `该失败由 \`${report.target.repository}\` 负责。报告由 MQDH 本地生成并经用户确认后提交；正文默认已脱敏。`,
      '',
      '## 脱敏',
      '',
      `- 已移除字段: ${report.redaction.fields_removed.join(', ') || 'none'}`,
      '- 未包含私人知识正文、完整会话、模型密钥或真实网络凭据。',
    ].join('\n')
  }

  /** Submit one report after explicit confirmation. */
  async submit(reportId: string, options: SubmitOptions): Promise<SubmitResult> {
    if (options.confirm !== true) throw new DiagnosticError('confirmation_required', 'submission requires explicit confirmation')
    const report = await this.read(reportId)
    if (report === null) throw new DiagnosticError('unknown_report', `unknown report: ${reportId}`)
    const repository = (options.repository ?? report.target.repository).trim()
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
      throw new DiagnosticError('invalid_repository', `invalid target repository: ${repository}`)
    }
    if (options.offline === true) {
      await this.queue(reportId)
      return {
        report_id: reportId, status: 'queued', repository, issue_url: null, comment: false,
        attachments_uploaded: [], attachment_errors: [],
      }
    }
    const token = options.token?.trim() || await this.#token()
    if (token === null || token === '') throw new DiagnosticError('token_missing', 'no Gitea token is configured for issue submission')
    const index = await this.#index()
    const now = Date.now()
    const recent = index.submissions.filter(timestamp => now - timestamp < 60 * 60 * 1000)
    if (recent.length >= this.#limitPerHour) {
      throw new DiagnosticError('rate_limited', `more than ${this.#limitPerHour} submissions in the last hour`)
    }
    const previous = index.reports.find(entry => entry.fingerprint === report.fingerprint
      && entry.issue_url !== null
      && entry.submitted_at !== null
      && now - Date.parse(entry.submitted_at) < this.#dedupeWindowMs)
    const title = (options.title ?? this.#defaultTitle(report)).slice(0, 200)
    const body = options.body ?? this.#defaultBody(report)
    if (previous !== undefined && previous.issue_url !== null) {
      const number = issueNumber(previous.issue_url)
      if (number !== null) {
        await this.#api(repository, token, `issues/${number}/comments`, { body })
        await this.#markSubmitted(report, repository, previous.issue_url, previous.issue_url, now)
        return {
          report_id: reportId, status: 'deduplicated', repository, issue_url: previous.issue_url,
          comment: true, attachments_uploaded: [], attachment_errors: [],
        }
      }
    }
    const created = await this.#api(repository, token, 'issues', { title, body, labels: [] })
    const url = typeof created.html_url === 'string' ? created.html_url : typeof created.url === 'string' ? created.url : null
    const number = typeof created.number === 'number' ? created.number : url === null ? null : issueNumber(url)
    if (url === null) throw new DiagnosticError('submit_failed', 'Gitea accepted the issue but returned no URL')
    const uploaded: string[] = []
    const attachmentErrors: string[] = []
    if (number !== null) {
      for (const name of options.attachments ?? []) {
        try {
          const bytes = await this.#attachment(reportId, name)
          const form = multipartFile('attachment', name, bytes)
          await this.#api(repository, token, `issues/${number}/assets?name=${encodeURIComponent(name)}`, form.body, form.contentType)
          uploaded.push(name)
        } catch (error) {
          attachmentErrors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    await this.#markSubmitted(report, repository, url, null, now)
    return {
      report_id: reportId, status: 'submitted', repository, issue_url: url, comment: false,
      attachments_uploaded: uploaded, attachment_errors: attachmentErrors,
    }
  }

  /** Read one attachment strictly inside the report directory. */
  async #attachment(reportId: string, name: string): Promise<Buffer> {
    if (!safeId(name)) throw new DiagnosticError('invalid_attachment', `invalid attachment name: ${name}`)
    const directory = join(this.#reportDir(reportId), 'attachments')
    const path = join(directory, name)
    assertWithin(directory, path, 'attachment')
    const info = await stat(path)
    if (!info.isFile() || info.size > 4 * 1024 * 1024) {
      throw new DiagnosticError('invalid_attachment', `attachment is missing or exceeds 4 MiB: ${name}`)
    }
    return await readFile(path)
  }

  /** Record the submitted issue in the report and index. */
  async #markSubmitted(
    report: DiagnosticReport,
    repository: string,
    url: string,
    commentOf: string | null,
    timestamp: number,
  ): Promise<void> {
    const now = new Date(timestamp).toISOString()
    const updated: DiagnosticReport = {
      ...report,
      status: 'submitted',
      updated_at: now,
      issue: { url, submitted_at: now, comment_of: commentOf },
    }
    await writeJsonAtomic(join(this.#reportDir(report.report_id), 'report.json'), updated)
    const index = await this.#index()
    await this.#writeIndex({
      ...index,
      reports: index.reports.map(entry => entry.report_id === report.report_id
        ? { ...entry, status: 'submitted', repository, issue_url: url, submitted_at: now }
        : entry),
      submissions: [...index.submissions, timestamp].slice(-500),
    })
  }

  /** Call the configured Gitea API for issue operations. */
  async #api(repository: string, token: string, path: string, payload: unknown, contentType = 'application/json'): Promise<Record<string, unknown>> {
    const base = this.#network.config.issueEndpoint.replace(/\/$/, '')
    const body = payload instanceof Uint8Array ? payload : Buffer.from(JSON.stringify(payload))
    let response
    try {
      response = await this.#network.request({
        purpose: 'issue',
        url: `${base}/repos/${repository}/${path}`,
        method: 'POST',
        headers: {
          authorization: `token ${token}`,
          'content-type': contentType,
          accept: 'application/json',
        },
        body,
        maxBytes: 1024 * 1024,
        timeoutMs: 30_000,
      })
    } catch (error) {
      if (error instanceof NetworkError) throw new DiagnosticError(`submit_${error.code}`, error.message)
      throw error
    }
    const text = response.body.toString('utf8')
    if (response.status < 200 || response.status >= 300) {
      const detail = redactText(text.slice(0, 300), { home: this.#layout.home }).text
      throw new DiagnosticError(`submit_http_${response.status}`, `Gitea API returned ${response.status}: ${detail}`)
    }
    if (text.trim() === '') return {}
    try {
      const parsed: unknown = JSON.parse(text)
      return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
    } catch {
      throw new DiagnosticError('submit_invalid_response', 'Gitea API returned invalid JSON')
    }
  }
}

/** Whether a report id names a readable report file. */
export function isReportId(value: string): boolean {
  return safeId(value)
}

/** Extract the issue number from a Gitea issue URL. */
function issueNumber(url: string): number | null {
  const match = /\/issues\/(\d+)(?:$|[/?#])/.exec(url)
  if (match?.[1] === undefined) return null
  const number = Number.parseInt(match[1], 10)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

/** Render a user-readable summary. */
export function summaryOf(report: DiagnosticReport): string {
  return [
    `# MQDH 诊断报告 ${report.report_id}`,
    '',
    `- 生成时间: ${report.created_at}`,
    `- 错误: \`${report.error.code}\` (${report.error.area}/${report.error.phase})`,
    `- 指纹: \`${report.fingerprint}\``,
    `- 建议责任仓库: \`${report.target.repository}\``,
    `- 状态: ${report.status}`,
    '',
    '## 现象',
    '',
    report.error.message,
    '',
    '## 已核实身份',
    '',
    `- 应用 ${report.identity.app.version} (source ${report.identity.app.source_sha ?? 'unknown'})`,
    `- 平台 ${report.identity.platform.target} / Node ${report.identity.platform.node}`,
    `- 运行时 ${report.identity.runtime.version ?? 'not installed'}`,
    `- Bundle ${report.identity.runtime.bundle_digest ?? 'unknown'}`,
    '',
    '## 脱敏',
    '',
    report.redaction.fields_removed.length === 0
      ? '未发现需要移除的字段。'
      : `已移除: ${report.redaction.fields_removed.join(', ')}`,
    '',
    '发送前请核对完整内容；提交动作不会被自动触发。',
  ].join('\n')
}

/** Record attachment metadata for a report file (used by the Web upload path). */
export async function attachFile(layout: MdhLayout, report: DiagnosticReport, name: string, bytes: Buffer): Promise<DiagnosticReport> {
  if (!safeId(name)) throw new DiagnosticError('invalid_attachment', `invalid attachment name: ${name}`)
  const directory = join(layout.evidence, 'reports', report.report_id, 'attachments')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(join(directory, name), bytes, { mode: 0o600 })
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const updated: DiagnosticReport = {
    ...report,
    attachments: [...report.attachments, { name, size: bytes.byteLength, sha256 }],
    updated_at: new Date().toISOString(),
  }
  await writeJsonAtomic(join(dirname(join(directory, name)), '..', 'report.json'), updated)
  return updated
}
