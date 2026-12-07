/**
 * The six model-facing Marqdo operations.
 *
 * These are application actions, not Marqdo builtins. Each definition is a plain
 * ToolDefinition so the package has no runtime dependency on an upstream tool
 * library; the Cordis registry validates arguments and the capability host owns
 * approval, cancellation and event logging.
 *
 * @module @marqdo/mqdh-harness/tools
 */

import { isAbsolute, join, relative } from 'node:path'
import { digestFile, isFile } from '../core/fsx.ts'
import type { MdhRuntime } from '../runtime.ts'
import type { CheckedDocument, Grants, SandboxMode } from '../execution/cli.ts'
import { formatSignature } from '../execution/analysis.ts'
import {
  functionDefaultsMap,
  functionParamsJsonSchema,
  parseCallTarget,
  prepareFunctionCall,
  qualifiedFunctionName,
} from '../execution/call-adapter.ts'
import type { ComponentKind } from '../dev/types.ts'
import type { Context } from '@deepseek-ai/cordis'

/** Approval outcome from the capability host. */
type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** Minimal service surface used from the injected Cordis context. */
interface ApprovalService {
  request(request: {
    agent: unknown
    toolName: string
    callId?: unknown
    reason?: string
    signal?: AbortSignal
  }): Promise<ApprovalOutcome>
}

/** Agent identity visible to a tool execution. */
interface AgentIdentity {
  readonly id: string
}

/** Tool execution context fields consumed here. */
interface ToolExec {
  readonly agent?: AgentIdentity | undefined
  readonly callId?: unknown
  readonly signal: AbortSignal
}

/** One registered tool value. */
export interface MdhToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): { type: 'text'; text: string }[]
  }
  execute(args: unknown, exec: ToolExec): Promise<unknown>
}

/** Build one tool definition with shared rendering. */
function define(options: {
  name: string
  description: string
  parameters: Record<string, unknown>
  outputSchema: Record<string, unknown>
  execute(args: unknown, exec: ToolExec): Promise<unknown>
  render(value: unknown): string
}): MdhToolDefinition {
  return {
    name: options.name,
    description: options.description,
    parameters: { type: 'object', additionalProperties: false, ...options.parameters },
    output: {
      schema: { type: 'object', additionalProperties: true, ...options.outputSchema },
      render: (_args, value) => [{ type: 'text', text: options.render(value) }],
    },
    execute: options.execute,
  }
}

/** Ask the trusted host for one-shot approval; every failure path denies. */
async function approve(ctx: Context, exec: ToolExec, toolName: string, reason: string): Promise<ApprovalOutcome> {
  const approval = ctx.get('approval' as never) as ApprovalService | undefined
  if (!approval || typeof approval.request !== 'function') return 'unavailable'
  if (exec.agent === undefined) return 'unavailable'
  return await approval.request({
    agent: exec.agent,
    toolName,
    callId: exec.callId,
    reason,
    signal: exec.signal,
  })
}

/** Short text of one unknown value. */
function textOf(value: unknown, max = 800): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** Approved grants summary for the approval prompt. */
function grantSummary(grants: Record<string, unknown>): string {
  const parts: string[] = []
  for (const key of ['read', 'write', 'net', 'env', 'process']) {
    const value = grants[key]
    if (Array.isArray(value) && value.length > 0) parts.push(`${key}=${value.join(',')}`)
  }
  if (grants.random) parts.push('random')
  if (grants.foreign) parts.push('foreign')
  return parts.length > 0 ? parts.join(' ') : 'no resource grants'
}

/** Build the tool set bound to one runtime and Cordis context. */
export function createTools(ctx: Context, runtime: MdhRuntime): MdhToolDefinition[] {
  const find = define({
    name: 'marqdo_find',
    description: 'Find installed or workspace Marqdo functions, stdlib modules and CLI tool commands relevant to a query. Static query only: it installs and executes nothing.',
    parameters: {
      properties: {
        query: { type: 'string', description: 'Name, namespace or signature fragment' },
        kind: { type: 'string', enum: ['function', 'tool', 'stdlib', 'ext'], description: 'Optional candidate kind' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum candidates' },
        path: { type: 'string', description: 'Optional workspace subtree' },
      },
      required: ['query'],
    },
    outputSchema: {
      properties: { candidates: { type: 'array', items: { type: 'object', additionalProperties: true } } },
      required: ['candidates'],
    },
    execute: async (raw, exec) => {
      const args = raw as { query: string; kind?: string; limit?: number; path?: string }
      const candidates = await runtime.find(args.query, {
        kind: args.kind,
        limit: args.limit,
        path: args.path,
        sessionId: exec.agent?.id ?? null,
      })
      return { candidates, query: args.query, count: candidates.length }
    },
    render: (value) => {
      const list = (value as { candidates?: unknown[] }).candidates ?? []
      if (list.length === 0) return 'No matching installed or workspace capability.'
      return list.map((item) => {
        const candidate = item as { id: string; title: string; signature: string | null; availability: string }
        return `- ${candidate.title}${candidate.signature ? ` ${candidate.signature}` : ''} [${candidate.availability}] (${candidate.id})`
      }).join('\n')
    },
  })

  const read = define({
    name: 'marqdo_read',
    description: 'Read the exact source text of one candidate returned by marqdo_find or knowledge_search. Reads are bounded and verify the recorded digest; nothing is executed.',
    parameters: {
      properties: {
        candidate: { type: 'string', description: 'Exact candidate id' },
        start: { type: 'integer', minimum: 0, description: 'Optional start byte' },
        end: { type: 'integer', minimum: 0, description: 'Optional end byte' },
        max_bytes: { type: 'integer', minimum: 1, maximum: 131072, description: 'Maximum bytes to return' },
      },
      required: ['candidate'],
    },
    outputSchema: {
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    execute: async (raw) => {
      const args = raw as { candidate: string; start?: number; end?: number; max_bytes?: number }
      return await runtime.read(args.candidate, { start: args.start, end: args.end, maxBytes: args.max_bytes })
    },
    render: (value) => {
      const result = value as { text: string; source_ref: string; start: number; end: number }
      return `${result.source_ref} [${result.start}-${result.end}]\n\n${result.text}`
    },
  })

  const check = define({
    name: 'marqdo_check',
    description: 'Statically check a workspace .mq.md document with the installed Marqdo CLI and return Analysis 3 facts and diagnostics. Never executes the document.',
    parameters: {
      properties: { path: { type: 'string', description: 'Workspace-relative document path' } },
      required: ['path'],
    },
    outputSchema: {
      properties: { ok: { type: 'boolean' }, analysis_digest: { type: 'string' } },
      required: ['ok'],
    },
    execute: async (raw, exec) => {
      const args = raw as { path: string }
      try {
        const checked = await runtime.check(args.path, { sessionId: exec.agent?.id ?? null })
        const diagnostics = checked.analysis.diagnostics.map(diagnostic => ({
          severity: diagnostic.severity, code: diagnostic.code, message: diagnostic.message,
          line: diagnostic.line, column: diagnostic.column,
        }))
        return {
          ok: !diagnostics.some(diagnostic => diagnostic.severity === 'error'),
          path: args.path,
          source_digest: checked.sourceDigest,
          analysis_digest: checked.analysis.digest,
          functions: checked.analysis.functions.map(fn => ({
            id: fn.id,
            name: qualifiedFunctionName(fn),
            target: `${args.path}#${qualifiedFunctionName(fn)}`,
            signature: formatSignature(fn),
            parameters: fn.parameters,
            param_schema: functionParamsJsonSchema(fn),
            defaults: functionDefaultsMap(fn),
            effects: fn.effects,
            span: fn.span,
          })),
          diagnostics,
        }
      } catch (error) {
        return { ok: false, path: args.path, error: error instanceof Error ? error.message : String(error) }
      }
    },
    render: (value) => {
      const result = value as { ok: boolean; diagnostics?: unknown[]; error?: string }
      if (result.error) return `Check failed: ${result.error}`
      const diagnostics = result.diagnostics ?? []
      return `Check ${result.ok ? 'passed' : 'found errors'} (${diagnostics.length} diagnostic(s)).`
    },
  })

  const program = define({
    name: 'marqdo_program',
    description: 'Execute a checked workspace .mq.md document as one program (run main or call one function) after user approval. Only workspace paths, official mode/grants and name=value arguments are accepted; arbitrary CLI flags are rejected. Returns the validated Observation result and an evidence id.',
    parameters: {
      properties: {
        path: { type: 'string', description: 'Workspace-relative .mq.md path' },
        action: { type: 'string', enum: ['run', 'call'], description: 'Run main or call one function' },
        function: { type: 'string', description: 'Qualified function name for call' },
        args: { type: 'array', items: { type: 'string' }, description: 'Official name=value constant arguments' },
        mode: { type: 'string', enum: ['pure', 'project', 'strict'], description: 'Sandbox mode' },
        grants: {
          type: 'object',
          additionalProperties: false,
          properties: {
            read: { type: 'array', items: { type: 'string' } },
            write: { type: 'array', items: { type: 'string' } },
            net: { type: 'array', items: { type: 'string' } },
            env: { type: 'array', items: { type: 'string' } },
            process: { type: 'array', items: { type: 'string' } },
            random: { type: 'boolean' },
            foreign: { type: 'boolean' },
          },
        },
      },
      required: ['path', 'action', 'mode'],
    },
    outputSchema: {
      properties: { status: { type: 'string' } },
      required: ['status'],
    },
    execute: async (raw, exec) => {
      const args = raw as {
        path: string
        action: 'run' | 'call'
        function?: string
        args?: string[]
        mode: 'pure' | 'project' | 'strict'
        grants?: Record<string, unknown>
      }
      const grants = args.grants ?? {}
      const sessionId = exec.agent?.id ?? null
      let checked: CheckedDocument
      try {
        checked = await runtime.check(args.path, { sessionId })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await runtime.diagnostics.capture({
          code: 'cli.check_failed',
          area: 'cli',
          phase: 'check',
          message,
          detail: { document: args.path },
          cause: error,
        }).catch(() => undefined)
        return { status: 'check_failed', error: message, executed: false }
      }
      const errors = checked.analysis.diagnostics.filter(diagnostic => diagnostic.severity === 'error')
      if (errors.length > 0) {
        return {
          status: 'check_failed', executed: false,
          diagnostics: errors.map(diagnostic => ({ code: diagnostic.code, message: diagnostic.message, line: diagnostic.line })),
        }
      }
      const reason = `Execute ${args.path} (${args.action}${args.function ? ` ${args.function}` : ''}) mode=${args.mode}, ${grantSummary(grants)}; Analysis ${checked.analysis.digest}`
      const outcome = await approve(ctx, exec, 'marqdo_program', reason)
      if (outcome !== 'allowed-once') {
        return { status: 'not_approved', approval: outcome, executed: false }
      }
      try {
        const result = await runtime.execute({
          relativePath: args.path,
          action: args.action,
          functionName: args.function,
          args: args.args ?? [],
          mode: args.mode,
          grants: {
            read: (grants.read as string[] | undefined),
            write: (grants.write as string[] | undefined),
            net: (grants.net as string[] | undefined),
            env: (grants.env as string[] | undefined),
            process: (grants.process as string[] | undefined),
            random: grants.random === true,
            foreign: grants.foreign === true,
          },
          checked,
          sessionId,
        })
        const observation = result.executed.observation
        const ok = observation.status === 'completed' && observation.violations.length === 0
        return {
          status: ok ? 'completed' : observation.status,
          executed: true,
          value: observation.value ?? null,
          value_render: result.evidence.result.value_render,
          run_id: observation.runId ?? null,
          evidence_id: result.evidence.run_id,
          analysis_digest: observation.analysisDigest ?? null,
          event_count: observation.eventCount,
          violations: observation.violations,
          error: observation.error ?? null,
          stderr: textOf(result.executed.run.stderr, 600),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await runtime.diagnostics.capture({
          code: 'cli.execution_failed',
          area: 'cli',
          phase: args.action,
          message,
          detail: {
            document: args.path,
            action: args.action,
            function: args.function ?? null,
            analysis_digest: checked.analysis.digest,
          },
          cause: error,
        }).catch(() => undefined)
        return { status: 'failed', executed: false, error: message }
      }
    },
    render: (value) => {
      const result = value as { status: string; value_render?: string | null; evidence_id?: string; violations?: string[]; error?: unknown }
      const lines = [`Execution status: ${result.status}`]
      if (result.value_render) lines.push(`Result: ${result.value_render}`)
      if (result.violations && result.violations.length > 0) lines.push(`Violations: ${result.violations.join('; ')}`)
      if (result.error) lines.push(`Error: ${textOf(result.error)}`)
      if (result.evidence_id) lines.push(`Evidence: ${result.evidence_id}`)
      return lines.join('\n')
    },
  })

  const ecosystem = define({
    name: 'marqdo_ecosystem',
    description: 'Inspect the four Marqdo layers or request a controlled install, rollback, cleanup or CLI Tool change. A model can name a trusted component id and version only; it cannot provide URLs, argv or install paths. Mutations require approval.',
    parameters: {
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'capabilities', 'install', 'rollback', 'cleanup', 'tool_install', 'tool_remove'],
        },
        component: { type: 'string', enum: ['cli'], description: 'Trusted component id for install' },
        version: { type: 'string', description: 'Exact trusted release version or tag' },
        tool_path: { type: 'string', description: 'Workspace-relative tool.json for tool_install' },
        command: { type: 'string', description: 'Tool command for tool_remove' },
      },
      required: ['action'],
    },
    outputSchema: { properties: { action: { type: 'string' } }, required: ['action'] },
    execute: async (raw, exec) => {
      const args = raw as { action: string; component?: string; version?: string; tool_path?: string; command?: string }
      if (args.action === 'status') {
        return { action: 'status', ...(await runtime.status()) }
      }
      if (args.action === 'capabilities') {
        return {
          action: 'capabilities',
          capabilities: await runtime.visibleCapabilities(exec.agent?.id ?? null),
        }
      }
      const reason = `Marqdo ecosystem ${args.action}${args.component ? ` ${args.component}` : ''}${args.version ? ` ${args.version}` : ''}${args.tool_path ? ` ${args.tool_path}` : ''}${args.command ? ` ${args.command}` : ''}`
      const outcome = await approve(ctx, exec, 'marqdo_ecosystem', reason)
      if (outcome !== 'allowed-once') return { action: args.action, status: 'not_approved', approval: outcome }
      try {
        if (args.action === 'install') {
          if (args.component && args.component !== 'cli') return { action: 'install', status: 'rejected', error: 'only the cli runtime is installable' }
          const result = await runtime.ecosystem.install({ version: args.version })
          return {
            action: 'install', status: 'installed',
            environment: result.environment.id, version: result.environment.version,
            platform: result.environment.platform, bundle: result.environment.bundle.tree_digest,
            previous: result.environment.previous,
          }
        }
        if (args.action === 'rollback') {
          const result = await runtime.ecosystem.rollback()
          return { action: 'rollback', status: 'rolled_back', active: result.active.id, previous: result.previous?.id ?? null }
        }
        if (args.action === 'cleanup') {
          return { action: 'cleanup', status: 'cleaned', ...(await runtime.ecosystem.cleanup()) }
        }
        if (args.action === 'tool_install') {
          if (!args.tool_path) return { action: 'tool_install', status: 'rejected', error: 'tool_path is required' }
          if (isAbsolute(args.tool_path)) return { action: 'tool_install', status: 'rejected', error: 'tool_path must be workspace-relative' }
          const absolute = join(runtime.workspace, args.tool_path)
          const rel = relative(runtime.workspace, absolute)
          if (rel.startsWith('..') || isAbsolute(rel)) return { action: 'tool_install', status: 'rejected', error: 'tool_path escapes the workspace' }
          if (!(await isFile(absolute))) return { action: 'tool_install', status: 'rejected', error: 'tool_path is not a file' }
          const installed = await runtime.ecosystem.installTool(absolute)
          return { action: 'tool_install', status: 'installed', command: installed.command, output: textOf(installed.cliStdout, 500) }
        }
        if (args.action === 'tool_remove') {
          if (!args.command) return { action: 'tool_remove', status: 'rejected', error: 'command is required' }
          const output = await runtime.ecosystem.removeTool(args.command)
          return { action: 'tool_remove', status: 'removed', command: args.command, output: textOf(output, 500) }
        }
        return { action: args.action, status: 'rejected', error: 'unsupported action' }
      } catch (error) {
        return { action: args.action, status: 'failed', error: error instanceof Error ? error.message : String(error) }
      }
    },
    render: (value) => {
      const result = value as { action: string; status?: string; error?: string; runtime?: { version: string | null } }
      if (result.error) return `Ecosystem ${result.action}: ${result.status ?? 'failed'} — ${textOf(result.error)}`
      if (result.action === 'status') return `Ecosystem status (runtime ${result.runtime?.version ?? 'not installed'}).`
      if (result.action === 'capabilities') {
        const capabilities = (result as {
          capabilities?: { name: string; kind: string; version: string; enabled_by: string[] }[]
        }).capabilities ?? []
        if (capabilities.length === 0) return 'No capability is enabled for this session.'
        return capabilities.map(capability => `- ${capability.name} (${capability.kind} ${capability.version}) enabled by ${capability.enabled_by.join(', ')}`).join('\n')
      }
      return `Ecosystem ${result.action}: ${result.status ?? 'done'}`
    },
  })

  const knowledgeSearch = define({
    name: 'knowledge_search',
    description: 'Search the user\'s enabled private static knowledge collections. Returns bounded snippets with collection, exact source path, digest and heading/anchor identity. Read-only: knowledge never executes, installs or grants permissions.',
    parameters: {
      properties: {
        query: { type: 'string', description: 'Search query' },
        collections: { type: 'array', items: { type: 'string' }, description: 'Optional collection ids' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: 'Maximum hits' },
      },
      required: ['query'],
    },
    outputSchema: {
      properties: { hits: { type: 'array', items: { type: 'object', additionalProperties: true } } },
      required: ['hits'],
    },
    execute: async (raw) => {
      const args = raw as { query: string; collections?: string[]; limit?: number }
      return await runtime.searchKnowledge(args.query, { collections: args.collections, limit: args.limit })
    },
    render: (value) => {
      const result = value as {
        mode?: string
        note?: string
        index_current?: boolean
        hits?: { collection_name: string; rel_path: string; title: string; snippet: string; stale: boolean }[]
      }
      const hits = result.hits ?? []
      if (hits.length === 0) return `No knowledge hit. ${result.note ?? ''}`
      const lines = [`${hits.length} knowledge hit(s), mode=${result.mode ?? 'unknown'}, index_current=${String(result.index_current ?? false)}`]
      for (const hit of hits) {
        lines.push(`- ${hit.collection_name} / ${hit.rel_path} — ${hit.title}${hit.stale ? ' (STALE)' : ''}\n  ${hit.stale ? 'source digest changed' : hit.snippet.slice(0, 400)}`)
      }
      return lines.join('\n')
    },
  })

  /** Snapshot workspace `marqdo.lock` digest (or null when absent). */
  async function readLockDigest(): Promise<string | null> {
    try {
      return await digestFile(join(runtime.workspace, 'marqdo.lock'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  /** Snapshot active runtime environment identity for drift detection across approval. */
  async function readEnvironmentIdentity(sessionId: string | null): Promise<{ readonly id: string | null; readonly bin: string | null }> {
    const [environment, cli] = await Promise.all([
      runtime.ecosystem.resolveForSession(sessionId).catch(() => undefined),
      runtime.cli(sessionId).catch(() => undefined),
    ])
    return { id: environment?.id ?? null, bin: cli?.bin ?? null }
  }

  /** Shared execution path for structured `marqdo_call` and projected `.mq.md` function tools. */
  async function executeStructuredCall(
    toolName: string,
    args: {
      readonly target: string
      readonly params?: Record<string, unknown> | undefined
      readonly mode?: SandboxMode | undefined
      readonly grants?: Record<string, unknown> | undefined
      readonly rule_source?: string | undefined
      readonly expectedSourceDigest?: string | undefined
      readonly expectedAnalysisDigest?: string | undefined
      readonly expectedLockDigest?: string | null | undefined
      readonly expectedEnvironmentId?: string | null | undefined
    },
    exec: ToolExec,
  ): Promise<Record<string, unknown>> {
    const sessionId = exec.agent?.id ?? null
    let parsedTarget
    try {
      parsedTarget = parseCallTarget(args.target)
    } catch (error) {
      return { status: 'invalid_call', executed: false, error: error instanceof Error ? error.message : String(error) }
    }
    let checked: CheckedDocument
    try {
      checked = await runtime.check(parsedTarget.relativePath, { sessionId })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { status: 'check_failed', executed: false, error: message }
    }
    if (args.expectedSourceDigest && args.expectedSourceDigest !== checked.sourceDigest) {
      return {
        status: 'stale_signature',
        executed: false,
        error: `Document ${parsedTarget.relativePath} changed since tool projection`
          + ` (expected ${args.expectedSourceDigest}, current ${checked.sourceDigest}); refresh before calling.`,
        current_source_digest: checked.sourceDigest,
      }
    }
    if (args.expectedAnalysisDigest && args.expectedAnalysisDigest !== checked.analysis.digest) {
      return {
        status: 'source_changed',
        executed: false,
        error: `Analysis digest changed for ${parsedTarget.relativePath}`
          + ` (expected ${args.expectedAnalysisDigest}, current ${checked.analysis.digest}); re-check before calling.`,
        current_analysis_digest: checked.analysis.digest,
      }
    }
    const lockBefore = await readLockDigest()
    if (args.expectedLockDigest !== undefined && args.expectedLockDigest !== lockBefore) {
      return {
        status: 'dependency_changed',
        executed: false,
        error: `Project dependency lock changed (expected ${args.expectedLockDigest ?? 'none'}, current ${lockBefore ?? 'none'});`
          + ' re-verify dependencies before calling.',
        current_lock_digest: lockBefore,
      }
    }
    const envBefore = await readEnvironmentIdentity(sessionId)
    if (args.expectedEnvironmentId !== undefined && args.expectedEnvironmentId !== envBefore.id) {
      return {
        status: 'environment_changed',
        executed: false,
        error: `Runtime environment changed (expected ${args.expectedEnvironmentId ?? 'none'}, current ${envBefore.id ?? 'none'});`
          + ' re-confirm environment before calling.',
        current_environment_id: envBefore.id,
      }
    }
    const rawGrants = args.grants ?? {}
    const grants: Grants = {
      read: rawGrants.read as string[] | undefined,
      write: rawGrants.write as string[] | undefined,
      net: rawGrants.net as string[] | undefined,
      env: rawGrants.env as string[] | undefined,
      process: rawGrants.process as string[] | undefined,
      random: rawGrants.random === true,
      foreign: rawGrants.foreign === true,
    }
    let prepared
    try {
      prepared = prepareFunctionCall({
        checked,
        target: parsedTarget,
        params: args.params,
        mode: args.mode,
        grants,
        ruleSource: args.rule_source,
      })
    } catch (error) {
      return { status: 'preflight_rejected', executed: false, error: error instanceof Error ? error.message : String(error) }
    }
    const outcome = await approve(ctx, exec, toolName, prepared.approvalReason)
    if (outcome !== 'allowed-once') {
      return { status: 'not_approved', approval: outcome, executed: false, target: `${prepared.relativePath}#${prepared.qualifiedName}` }
    }
    // Re-check environment, dependency lock, source and Analysis right before execution.
    const envAfter = await readEnvironmentIdentity(sessionId)
    if (envAfter.id !== envBefore.id || envAfter.bin !== envBefore.bin) {
      return {
        status: 'environment_changed',
        executed: false,
        error: `Runtime environment changed during approval (before=${envBefore.id ?? envBefore.bin ?? 'none'},`
          + ` after=${envAfter.id ?? envAfter.bin ?? 'none'}); re-confirm before executing.`,
      }
    }
    const lockAfter = await readLockDigest()
    if (lockAfter !== lockBefore) {
      return {
        status: 'dependency_changed',
        executed: false,
        error: `Project marqdo.lock changed during approval (before=${lockBefore ?? 'none'}, after=${lockAfter ?? 'none'});`
          + ' re-confirm before executing.',
      }
    }
    let freshChecked: CheckedDocument
    try {
      freshChecked = await runtime.check(prepared.relativePath, { sessionId })
    } catch (error) {
      return { status: 'check_failed', executed: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (freshChecked.sourceDigest !== checked.sourceDigest || freshChecked.analysis.digest !== checked.analysis.digest) {
      return {
        status: 'source_changed',
        executed: false,
        error: `Source or Analysis changed during approval for ${prepared.relativePath}; re-confirm before executing.`,
      }
    }
    try {
      const result = await runtime.execute({
        relativePath: prepared.relativePath,
        action: 'call',
        functionName: prepared.qualifiedName,
        args: prepared.encodedArgs,
        mode: prepared.mode,
        grants: prepared.grants,
        checked: freshChecked,
        sessionId,
      })
      const observation = result.executed.observation
      const ok = observation.status === 'completed' && observation.violations.length === 0
      return {
        status: ok ? 'completed' : observation.status,
        executed: true,
        target: `${prepared.relativePath}#${prepared.qualifiedName}`,
        rule_source: args.rule_source ?? null,
        signature: prepared.signature,
        mode: prepared.mode,
        value: observation.value ?? null,
        value_render: result.evidence.result.value_render,
        run_id: observation.runId ?? null,
        evidence_id: result.evidence.run_id,
        source_digest: freshChecked.sourceDigest,
        analysis_digest: observation.analysisDigest ?? null,
        lock_digest: lockAfter,
        environment_id: result.evidence.environment_id,
        event_count: observation.eventCount,
        violations: observation.violations,
        error: observation.error ?? null,
        stderr: textOf(result.executed.run.stderr, 600),
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { status: 'failed', executed: false, error: message }
    }
  }

  const callTool = define({
    name: 'marqdo_call',
    description: 'Call one checked workspace .mq.md function with natural JSON params (no manual CLI --arg escaping needed). Validates types, required params, defaults and declared effects against Analysis 3 before requesting user approval, executes via marqdo call, and returns validated Observation 1 + evidence_id.',
    parameters: {
      properties: {
        target: { type: 'string', description: 'Target "<path>#<Namespace.function>" or workspace candidate id from marqdo_find' },
        params: { type: 'object', additionalProperties: true, description: 'Natural JSON map of parameter names to values (Int, Float, Text, Bool, null/None, List, Record)' },
        mode: { type: 'string', enum: ['pure', 'project', 'strict'], description: 'Optional sandbox mode (pure functions default to pure)' },
        grants: {
          type: 'object',
          additionalProperties: false,
          properties: {
            read: { type: 'array', items: { type: 'string' } },
            write: { type: 'array', items: { type: 'string' } },
            net: { type: 'array', items: { type: 'string' } },
            env: { type: 'array', items: { type: 'string' } },
            process: { type: 'array', items: { type: 'string' } },
            random: { type: 'boolean' },
            foreign: { type: 'boolean' },
          },
        },
        rule_source: { type: 'string', description: 'Optional knowledge rule reference shown in the approval prompt' },
        expected_analysis_digest: { type: 'string', description: 'Optional Analysis 3 digest bound from candidate selection' },
        expected_lock_digest: { type: ['string', 'null'], description: 'Optional marqdo.lock digest bound from candidate selection' },
        expected_environment_id: { type: ['string', 'null'], description: 'Optional runtime environment id bound from candidate selection' },
      },
      required: ['target'],
    },
    outputSchema: {
      properties: { status: { type: 'string' } },
      required: ['status'],
    },
    execute: async (raw, exec) => {
      const args = raw as {
        target: string
        params?: Record<string, unknown>
        mode?: SandboxMode
        grants?: Record<string, unknown>
        rule_source?: string
        expected_analysis_digest?: string
        expected_lock_digest?: string | null
        expected_environment_id?: string | null
      }
      return await executeStructuredCall('marqdo_call', {
        target: args.target,
        params: args.params,
        mode: args.mode,
        grants: args.grants,
        rule_source: args.rule_source,
        expectedAnalysisDigest: args.expected_analysis_digest,
        expectedLockDigest: args.expected_lock_digest,
        expectedEnvironmentId: args.expected_environment_id,
      }, exec)
    },
    render: (value) => {
      const result = value as {
        status: string
        target?: string
        value_render?: string | null
        evidence_id?: string
        violations?: string[]
        error?: unknown
      }
      const lines = [`Call${result.target ? ` ${result.target}` : ''} status: ${result.status}`]
      if (result.value_render) lines.push(`Result: ${result.value_render}`)
      if (result.violations && result.violations.length > 0) lines.push(`Violations: ${result.violations.join('; ')}`)
      if (result.error) lines.push(`Error: ${textOf(result.error)}`)
      if (result.evidence_id) lines.push(`Evidence: ${result.evidence_id}`)
      return lines.join('\n')
    },
  })

  const devInspect = define({
    name: 'marqdo_dev_inspect',
    description: 'Inspect a workspace directory for Marqdo ecosystem component development (tool/std/ext/app) and run static compliance checks (minimum file set, AGENTS convention marker, anti-bloat gitlink depth, secret/private-path leak scan, and kind-specific contract checks). Read-only: writes and executes nothing.',
    parameters: {
      properties: {
        path: { type: 'string', description: 'Optional workspace-relative component directory (defaults to workspace root)' },
        kind: { type: 'string', enum: ['tool', 'std', 'ext', 'app'], description: 'Optional explicit component kind override' },
      },
    },
    outputSchema: {
      properties: { status: { type: 'string' }, component_kind: { type: 'string' }, findings: { type: 'array', items: { type: 'object', additionalProperties: true } } },
      required: ['status', 'component_kind', 'findings'],
    },
    execute: async (raw) => {
      const args = raw as { path?: string; kind?: ComponentKind }
      return await runtime.dev.check({ relativeDir: args.path, kind: args.kind, runCliChecks: false })
    },
    render: (value) => {
      const report = value as {
        status: string
        component_kind: string
        relative_root: string
        summary?: { errors: number; warnings: number }
        findings?: { severity: string; code: string; message: string; path?: string }[]
      }
      const lines = [
        `Component audit (${report.component_kind} at ${report.relative_root}): ${report.status} — ${String(report.summary?.errors ?? 0)} error(s), ${String(report.summary?.warnings ?? 0)} warning(s)`,
      ]
      for (const finding of (report.findings ?? []).slice(0, 12)) {
        lines.push(`- [${finding.severity}] ${finding.code}${finding.path ? ` (${finding.path})` : ''}: ${finding.message}`)
      }
      return lines.join('\n')
    },
  })

  const devScaffold = define({
    name: 'marqdo_dev_scaffold',
    description: 'Generate a deterministic, offline, convention-compliant minimal runnable Marqdo component skeleton (tool, std, ext, or app) inside a new workspace subdirectory. Requires user approval before writing files.',
    parameters: {
      properties: {
        kind: { type: 'string', enum: ['tool', 'std', 'ext', 'app'], description: 'Ecosystem component kind' },
        name: { type: 'string', description: 'Lowercase kebab-case component name (e.g. "rule-checker")' },
        directory: { type: 'string', description: 'Optional workspace-relative target subdirectory (defaults to name)' },
        description: { type: 'string', description: 'Short component responsibility summary' },
        domain: { type: 'string', description: 'Domain name for ext components (defaults to "web")' },
      },
      required: ['kind', 'name'],
    },
    outputSchema: {
      properties: { status: { type: 'string' } },
      required: ['status'],
    },
    execute: async (raw, exec) => {
      const args = raw as { kind: ComponentKind; name: string; directory?: string; description?: string; domain?: string }
      const targetDir = args.directory?.trim() || args.name
      const reason = `Scaffold compliant Marqdo ${args.kind} component "${args.name}" into workspace subdirectory "${targetDir}"`
      const outcome = await approve(ctx, exec, 'marqdo_dev_scaffold', reason)
      if (outcome !== 'allowed-once') {
        return { status: 'not_approved', approval: outcome, created: false }
      }
      try {
        const result = await runtime.dev.scaffold(args)
        return { status: 'created', created: true, ...result }
      } catch (error) {
        return { status: 'failed', created: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    render: (value) => {
      const res = value as { status: string; kind?: string; relative_root?: string; files?: string[]; error?: string }
      if (res.error) return `Scaffold failed: ${res.error}`
      if (res.status !== 'created') return `Scaffold ${res.status}`
      return `Scaffolded ${res.kind ?? 'component'} at ${res.relative_root ?? '.'} (${String(res.files?.length ?? 0)} files): ${(res.files ?? []).join(', ')}`
    },
  })

  const devVerify = define({
    name: 'marqdo_dev_verify',
    description: 'Run full ecosystem compliance verification and real marqdo CLI Analysis 3 checks on positive and negative .mq.md examples for a workspace tool/std/ext/app component, returning structured evidence. Requires user approval.',
    parameters: {
      properties: {
        path: { type: 'string', description: 'Optional workspace-relative component directory (defaults to workspace root)' },
        kind: { type: 'string', enum: ['tool', 'std', 'ext', 'app'], description: 'Optional explicit component kind override' },
      },
    },
    outputSchema: {
      properties: { status: { type: 'string' } },
      required: ['status'],
    },
    execute: async (raw, exec) => {
      const args = raw as { path?: string; kind?: ComponentKind }
      const target = args.path?.trim() || '.'
      const reason = `Verify Marqdo component at "${target}" (${args.kind ?? 'auto'}) using compliance rules and active marqdo CLI`
      const outcome = await approve(ctx, exec, 'marqdo_dev_verify', reason)
      if (outcome !== 'allowed-once') {
        return { status: 'not_approved', approval: outcome, verified: false }
      }
      try {
        const evidence = await runtime.dev.verify({ relativeDir: args.path, kind: args.kind })
        return { verified: true, ...evidence }
      } catch (error) {
        return { status: 'failed', verified: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    render: (value) => {
      const res = value as { status: string; markdown?: string; error?: string }
      if (res.error) return `Verification failed: ${res.error}`
      return res.markdown ?? `Verification status: ${res.status}`
    },
  })

  const knowledgeWorkbench = define({
    name: 'marqdo_knowledge_workbench',
    description: 'Compile, check, query and inspect cross-document links/backlinks and Analysis-verified callable functions in a workspace project knowledge scope using installed marqdo-knowledge. Static and offline: never executes .mq.md documents or modifies source files.',
    parameters: {
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'check', 'query', 'links', 'compile', 'audit_outcomes'],
          description: 'Workbench operation',
        },
        scope: { type: 'string', description: 'Workspace-relative project scope directory (defaults to ".")' },
        query: { type: 'string', description: 'Query text for action="query"' },
        path: { type: 'string', description: 'Scope-relative document path for action="links"' },
        kind: { type: 'string', description: 'Optional node kind filter (e.g. "function", "section")' },
        relation: { type: 'string', description: 'Optional relation filter (e.g. "references")' },
        reverse: { type: 'boolean', description: 'Traverse relation in reverse direction (backlinks)' },
        depth: { type: 'integer', minimum: 0, maximum: 6, description: 'Graph expansion depth' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum hits' },
        exact: { type: 'boolean', description: 'Exact match only' },
        rebuild: { type: 'boolean', description: 'Force full index rebuild for action="compile"' },
      },
      required: ['action'],
    },
    outputSchema: {
      properties: { action: { type: 'string' } },
      required: ['action'],
    },
    execute: async (raw) => {
      const args = raw as {
        action: 'status' | 'check' | 'query' | 'links' | 'compile' | 'audit_outcomes'
        scope?: string
        query?: string
        path?: string
        kind?: string
        relation?: string
        reverse?: boolean
        depth?: number
        limit?: number
        exact?: boolean
        rebuild?: boolean
      }
      if (args.action === 'status') {
        return {
          action: 'status',
          tool: await runtime.projectKnowledge.toolStatus(),
          scopes: await runtime.projectKnowledge.scopes(),
        }
      }
      if (args.action === 'check') {
        return { action: 'check', ...(await runtime.projectKnowledge.check({ scope: args.scope })) }
      }
      if (args.action === 'compile') {
        return { action: 'compile', ...(await runtime.projectKnowledge.compile({ scope: args.scope, rebuild: args.rebuild })) }
      }
      if (args.action === 'query') {
        if (!args.query || args.query.trim() === '') {
          return { action: 'query', ok: false, error: 'query is required for action="query"' }
        }
        return {
          action: 'query',
          ...(await runtime.projectKnowledge.query({
            scope: args.scope,
            query: args.query,
            kind: args.kind,
            relation: args.relation,
            reverse: args.reverse,
            depth: args.depth,
            limit: args.limit,
            exact: args.exact,
          })),
        }
      }
      if (args.action === 'links') {
        if (!args.path || args.path.trim() === '') {
          return { action: 'links', ok: false, error: 'path is required for action="links"' }
        }
        return { action: 'links', ...(await runtime.projectKnowledge.documentLinks({ scope: args.scope, path: args.path })) }
      }
      return { action: 'audit_outcomes', outcomes: await runtime.projectKnowledge.auditOutcomes() }
    },
    render: (value) => {
      const rec = value as Record<string, unknown>
      const action = String(rec.action ?? 'unknown')
      if (action === 'query') {
        if (rec.stale === true) return 'Project knowledge index is STALE (knowledge.database_stale); run compile before trusting query results.'
        if (rec.missing === true) return 'Project knowledge database is missing; run compile first.'
        type HitPreview = { disambiguated_label: string; kind: string; callable?: { target: string; signature: string } | null }
        const hits = Array.isArray(rec.hits) ? rec.hits as HitPreview[] : []
        if (hits.length === 0) return 'No project knowledge hits.'
        return hits.map(h => `- [${h.kind}] ${h.disambiguated_label}`
          + (h.callable ? ` → callable ${h.callable.target} ${h.callable.signature}` : '')).join('\n')
      }
      if (action === 'check') {
        const diags = Array.isArray(rec.diagnostics) ? rec.diagnostics.length : 0
        return `Project knowledge check (${String(rec.scope ?? '.')}): database=${String(rec.database ?? 'unknown')}, diagnostics=${String(diags)}`
      }
      if (action === 'compile') {
        return `Project knowledge compile (${String(rec.scope ?? '.')}): ok=${String(rec.ok)}, snapshot=${String(rec.snapshot_digest ?? 'none')}`
      }
      if (action === 'links') {
        const out = Array.isArray(rec.outgoing) ? rec.outgoing.length : 0
        const back = Array.isArray(rec.backlinks) ? rec.backlinks.length : 0
        const cands = Array.isArray(rec.callable_candidates) ? rec.callable_candidates.length : 0
        return `Document links: ${String(out)} outgoing, ${String(back)} backlink(s), ${String(cands)} verified callable candidate(s).`
      }
      return textOf(rec, 600)
    },
  })

  return [
    find, read, check, program, callTool, ecosystem, knowledgeSearch, knowledgeWorkbench,
    devInspect, devScaffold, devVerify,
  ]
}

/** Build opt-in dynamically projected `.mq.md` function tools for the current workspace. */
export async function createProjectedFunctionTools(ctx: Context, runtime: MdhRuntime): Promise<MdhToolDefinition[]> {
  const projection = await runtime.functionTools.project()
  const baseTools = createTools(ctx, runtime)
  const callTool = baseTools.find(t => t.name === 'marqdo_call')
  if (!callTool || projection.tools.length === 0) return []
  return projection.tools.map(projected => define({
    name: projected.toolName,
    description: projected.description,
    parameters: projected.paramSchema,
    outputSchema: {
      properties: { status: { type: 'string' } },
      required: ['status'],
    },
    execute: async (raw, exec) => {
      const params = (typeof raw === 'object' && raw !== null && !Array.isArray(raw))
        ? raw as Record<string, unknown>
        : {}
      // Re-check live digest before calling so modified `.mq.md` files never execute under stale projection.
      const fresh = await runtime.check(projected.relativePath, { sessionId: exec.agent?.id ?? null })
      if (fresh.sourceDigest !== projected.sourceDigest) {
        return {
          status: 'stale_signature',
          executed: false,
          target: projected.target,
          error: `Projected function tool "${projected.toolName}" is bound to digest ${projected.sourceDigest}, but ${projected.relativePath} is now ${fresh.sourceDigest}; refresh tool projection before executing.`,
        }
      }
      return await callTool.execute({
        target: `workspace:${projected.relativePath}#${projected.qualifiedName}@${projected.sourceDigest}`,
        params,
      }, exec)
    },
    render: value => callTool.output.render({}, value)[0]?.text ?? '',
  }))
}

/** Names of the tools this package registers. */
export const TOOL_NAMES = [
  'marqdo_find', 'marqdo_read', 'marqdo_check', 'marqdo_program', 'marqdo_call', 'marqdo_ecosystem',
  'knowledge_search', 'marqdo_knowledge_workbench',
  'marqdo_dev_inspect', 'marqdo_dev_scaffold', 'marqdo_dev_verify',
] as const
