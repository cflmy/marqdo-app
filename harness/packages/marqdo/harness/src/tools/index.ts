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
import { isFile } from '../core/fsx.ts'
import type { MdhRuntime } from '../runtime.ts'
import type { CheckedDocument } from '../execution/cli.ts'
import { formatSignature } from '../execution/analysis.ts'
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
            id: fn.id, name: fn.namespace ? `${fn.namespace}.${fn.localName}` : fn.localName,
            signature: formatSignature(fn), effects: fn.effects, span: fn.span,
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

  return [find, read, check, program, ecosystem, knowledgeSearch]
}

/** Names of the tools this package registers. */
export const TOOL_NAMES = [
  'marqdo_find', 'marqdo_read', 'marqdo_check', 'marqdo_program', 'marqdo_ecosystem', 'knowledge_search',
] as const
